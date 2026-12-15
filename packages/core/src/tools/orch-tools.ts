import { MASTRA_RESOURCE_ID_KEY } from "@mastra/core/request-context";
import { createTool } from "@mastra/core/tools";
import {
  ComposioExecuteRequestSchema,
  ComposioSearchRequestSchema,
  WebSearchArgsSchema,
  type ComposioToolDto,
  type WebSearchArgsDto,
  type WebSearchResponseDto,
} from "@orch/protocol";
import { z } from "zod";
import { OrchError } from "../errors.ts";

export interface OrchToolProviders {
  webSearch(args: WebSearchArgsDto, signal?: AbortSignal): Promise<WebSearchResponseDto>;
  composioSearch(
    userId: string,
    args: { query: string; toolkit?: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<ComposioToolDto[]>;
  composioExecute(
    userId: string,
    args: { slug: string; arguments: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<{ successful: boolean; data: unknown; error?: string | null }>;
}

function resolveToolUserId(requestContext?: { get: (key: string) => unknown }): string {
  const fromResource = requestContext?.get(MASTRA_RESOURCE_ID_KEY);
  if (typeof fromResource === "string" && fromResource.trim()) return fromResource;
  const fromOrch = requestContext?.get("orchUserId");
  if (typeof fromOrch === "string" && fromOrch.trim()) return fromOrch;
  throw OrchError.unauthenticated("Authenticated user identity required for tool execution");
}

export function createOrchTools(providers: OrchToolProviders) {
  const web_search = createTool({
    id: "web_search",
    description:
      "Search the live web using Tavily. Returns relevant page snippets, URLs, and optional answer summary.",
    inputSchema: WebSearchArgsSchema as z.ZodType<WebSearchArgsDto>,
    execute: async (input, context) => {
      return providers.webSearch(input, context?.abortSignal);
    },
  });

  const connector_search = createTool({
    id: "connector_search",
    description:
      "Search connected third-party app integrations (GitHub, Gmail, Drive, Slack, Jira, etc.) for available tools.",
    inputSchema: ComposioSearchRequestSchema,
    execute: async (input, context) => {
      const userId = resolveToolUserId(context?.requestContext);
      const tools = await providers.composioSearch(
        userId,
        {
          query: input.query,
          toolkit: input.toolkit,
          limit: input.limit,
        },
        context?.abortSignal,
      );
      return { tools };
    },
  });

  const connector_execute = createTool({
    id: "connector_execute",
    description:
      "Execute a Composio third-party integration tool by slug with its arguments.",
    inputSchema: ComposioExecuteRequestSchema,
    execute: async (input, context) => {
      const userId = resolveToolUserId(context?.requestContext);
      return providers.composioExecute(
        userId,
        {
          slug: input.slug,
          arguments: input.arguments ?? {},
        },
        context?.abortSignal,
      );
    },
  });

  return {
    web_search,
    connector_search,
    connector_execute,
  };
}
