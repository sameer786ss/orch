import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export interface CustomToolsDependencies {
  webSearch: (args: {
    query: string;
    topic?: "general" | "news" | "finance";
    includeDomains?: string[];
    excludeDomains?: string[];
  }) => Promise<unknown>;
  composioSearch?: (args: {
    query: string;
    toolkit?: string;
    limit?: number;
  }) => Promise<unknown>;
  composioExecute?: (args: {
    slug: string;
    arguments: Record<string, unknown>;
  }) => Promise<unknown>;
}

const WebSearchParams = Type.Object({
  query: Type.String({ description: "Search query string" }),
  topic: Type.Optional(
    Type.Union([
      Type.Literal("general"),
      Type.Literal("news"),
      Type.Literal("finance"),
    ]),
  ),
  includeDomains: Type.Optional(Type.Array(Type.String())),
  excludeDomains: Type.Optional(Type.Array(Type.String())),
});

const ConnectorSearchParams = Type.Object({
  query: Type.String({
    description: "Natural language description of the integration action needed",
  }),
  toolkit: Type.Optional(
    Type.String({ description: "Optional toolkit slug e.g. github, slack, gmail" }),
  ),
  limit: Type.Optional(Type.Number()),
});

const ConnectorExecuteParams = Type.Object({
  slug: Type.String({ description: "Exact Composio tool slug from connector_search" }),
  arguments: Type.Record(Type.String(), Type.Unknown(), {
    description: "JSON arguments matching the tool schema",
  }),
});

export function createOrchCustomTools(deps: CustomToolsDependencies): ToolDefinition[] {
  const tools: ToolDefinition[] = [];

  tools.push(
    defineTool({
      name: "web_search",
      label: "Web Search",
      description:
        "Search the live web using Tavily for up-to-date documentation, APIs, news, or facts.",
      parameters: WebSearchParams,
      async execute(_toolCallId, params) {
        const result = await deps.webSearch(params);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          details: result,
        };
      },
    }),
  );

  if (deps.composioSearch && deps.composioExecute) {
    const searchFn = deps.composioSearch;
    const executeFn = deps.composioExecute;

    tools.push(
      defineTool({
        name: "connector_search",
        label: "Connector Search",
        description:
          "Discover available connected SaaS app actions (GitHub, Slack, Gmail, Notion, Linear, Jira, Drive, Calendar) and inspect their input schemas.",
        parameters: ConnectorSearchParams,
        async execute(_toolCallId, params) {
          const result = await searchFn(params);
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            details: result,
          };
        },
      }),
      defineTool({
        name: "connector_execute",
        label: "Connector Execute",
        description:
          "Execute an authorized SaaS connector action using the slug returned by connector_search.",
        parameters: ConnectorExecuteParams,
        async execute(_toolCallId, params) {
          const result = await executeFn(params);
          return {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            details: result,
          };
        },
      }),
    );
  }

  return tools;
}
