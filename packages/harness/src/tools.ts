import type { ExecutionDriver } from "@orch/exec";
import type {
  ComposioMetaToolsResponseDto,
  WebSearchArgsDto,
  WebSearchResponseDto,
} from "@orch/protocol";
import { zodFunction } from "openai/helpers/zod";
import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { z } from "zod";

export interface HarnessGatewayClient {
  webSearch(args: WebSearchArgsDto, signal?: AbortSignal): Promise<WebSearchResponseDto>;
  getComposioMetaTools(userId: string, signal?: AbortSignal): Promise<ComposioMetaToolsResponseDto>;
  executeComposioMetaTool(
    userId: string,
    input: { sessionId: string; toolName: string; arguments: Record<string, unknown> },
    signal?: AbortSignal,
  ): Promise<{ successful: boolean; data: unknown; error?: string | null }>;
  listConnectedToolkits?(userId: string): Promise<string[]>;
}

export const ViewFileParamsSchema = z.object({
  path: z.string().describe("Relative file path inside the workspace."),
  startLine: z
    .number()
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe("1-based start line for text files."),
  endLine: z
    .number()
    .int()
    .min(1)
    .nullable()
    .optional()
    .describe("1-based inclusive end line for text files."),
});

export const WriteFileParamsSchema = z.object({
  path: z.string().describe("Relative file path to create or overwrite."),
  content: z.string().describe("Full file text contents."),
});

export const ReplaceFileContentParamsSchema = z.object({
  path: z.string().describe("Relative file path to edit."),
  target: z.string().describe("Exact unique substring in the file to replace."),
  replacement: z.string().describe("Replacement text."),
});

export const MultiReplaceFileContentParamsSchema = z.object({
  path: z.string().describe("Relative file path to edit."),
  edits: z
    .array(
      z.object({
        target: z.string().describe("Exact unique substring to replace."),
        replacement: z.string().describe("Replacement text."),
      }),
    )
    .min(1)
    .describe("Non-overlapping exact replacements."),
});

export const ListDirParamsSchema = z.object({
  path: z
    .string()
    .nullable()
    .optional()
    .describe("Directory path relative to workspace root (default '.')."),
  depth: z.number().int().min(1).max(8).nullable().optional().describe("Max directory traversal depth."),
});

export const SearchParamsSchema = z.object({
  query: z.string().min(1).describe("Search text or regex pattern."),
  path: z.string().nullable().optional().describe("Optional subdirectory or file to scope search."),
  isRegex: z.boolean().nullable().optional().describe("Interpret query as regex when true."),
  glob: z.string().nullable().optional().describe("Optional glob filter (e.g. '*.ts')."),
});

export const RunCommandParamsSchema = z.object({
  command: z.string().min(1).describe("Shell command to run inside the workspace."),
  cwd: z.string().nullable().optional().describe("Optional relative working directory."),
});

export const CommandStatusParamsSchema = z.object({
  commandId: z.string().min(1).describe("Command ID returned by detached run_command."),
  waitSecs: z
    .number()
    .int()
    .min(0)
    .max(30)
    .nullable()
    .optional()
    .describe("Optional seconds to wait for completion (0-30)."),
});

export const SendCommandInputParamsSchema = z.object({
  commandId: z.string().min(1).describe("Running background command ID."),
  input: z.string().describe("Text to write to stdin (include '\\n' if pressing Enter)."),
  eof: z.boolean().nullable().optional().describe("Close stdin after writing when true."),
});

export const KillCommandParamsSchema = z.object({
  commandId: z.string().min(1).describe("Running background command ID to terminate."),
});

export const WebSearchToolParamsSchema = z.object({
  query: z.string().min(1).describe("Web search query."),
  topic: z.enum(["general", "news", "finance"]).nullable().optional(),
  includeDomains: z.array(z.string()).nullable().optional(),
  excludeDomains: z.array(z.string()).nullable().optional(),
});

export const AskUserParamsSchema = z.object({
  question: z.string().min(1).describe("Clear question to ask the user."),
  options: z
    .array(z.string().min(1))
    .max(4)
    .nullable()
    .optional()
    .describe("Optional short quick-reply options (up to 4)."),
  allowFreeText: z
    .boolean()
    .nullable()
    .optional()
    .describe("Whether the user can type a custom reply (default true)."),
});

export function parseWebSearchArgs(args: Record<string, unknown>): WebSearchArgsDto {
  const parsed = WebSearchToolParamsSchema.parse(args);
  return {
    query: parsed.query,
    topic: parsed.topic ?? undefined,
    includeDomains: parsed.includeDomains ?? undefined,
    excludeDomains: parsed.excludeDomains ?? undefined,
  };
}

export const SubagentParamsSchema = z.object({
  role: z.enum(["explore", "architect", "execute"]).describe("Focused subagent role."),
  task: z.string().min(1).describe("Self-contained subtask description."),
});

/**
 * Generates an OpenAI strict function-tool definition via `zodFunction`, while omitting
 * `$brand` / `$parseRaw` so `streamRunner.finalChatCompletion()` does not abort the turn with an
 * unhandled `ZodError` if an OpenAI-compatible model omits or mistypes a field; tool argument
 * validation runs per-tool inside `executeRunLoop` so the model receives structured error feedback.
 */
function strictTool(options: {
  name: string;
  description: string;
  parameters: z.ZodTypeAny;
}): ChatCompletionTool {
  const built = zodFunction(options);
  return {
    type: "function",
    function: {
      name: built.function.name,
      description: built.function.description,
      parameters: built.function.parameters,
      strict: true,
    },
  };
}

export function buildCoreToolDefinitions(includeSubagent: boolean): ChatCompletionTool[] {
  const base: ChatCompletionTool[] = [
    strictTool({
      name: "view_file",
      description:
        "Inspect a workspace file. Returns line-numbered text (with optional startLine/endLine) or multimodal image content for vision models.",
      parameters: ViewFileParamsSchema,
    }),
    strictTool({
      name: "write_file",
      description: "Create a new file or overwrite an existing file in the workspace.",
      parameters: WriteFileParamsSchema,
    }),
    strictTool({
      name: "replace_file_content",
      description: "Replace one exact unique substring inside a workspace file.",
      parameters: ReplaceFileContentParamsSchema,
    }),
    strictTool({
      name: "multi_replace_file_content",
      description: "Atomically apply multiple non-overlapping exact replacements in a workspace file.",
      parameters: MultiReplaceFileContentParamsSchema,
    }),
    strictTool({
      name: "list_dir",
      description: "List files and subdirectories inside the workspace.",
      parameters: ListDirParamsSchema,
    }),
    strictTool({
      name: "search",
      description: "Search file contents using ripgrep across the workspace.",
      parameters: SearchParamsSchema,
    }),
    strictTool({
      name: "run_command",
      description:
        "Execute a shell command in the workspace. Waits up to 30 seconds in foreground, then detaches and returns a commandId.",
      parameters: RunCommandParamsSchema,
    }),
    strictTool({
      name: "command_status",
      description: "Check output and exit status of a detached background command.",
      parameters: CommandStatusParamsSchema,
    }),
    strictTool({
      name: "send_command_input",
      description: "Send stdin text (or EOF) to a running background command.",
      parameters: SendCommandInputParamsSchema,
    }),
    strictTool({
      name: "kill_command",
      description: "Terminate a running background command.",
      parameters: KillCommandParamsSchema,
    }),
    strictTool({
      name: "web_search",
      description: "Search the web via Tavily (basic search, up to 5 URLs).",
      parameters: WebSearchToolParamsSchema,
    }),
    strictTool({
      name: "ask_user",
      description:
        "Ask the user a clarifying question (optionally with quick-reply options) and pause until they respond.",
      parameters: AskUserParamsSchema,
    }),
  ];

  if (includeSubagent) {
    base.push(
      strictTool({
        name: "subagent",
        description:
          "Delegate a focused subtask to a subagent (explore: read-only search, architect: read-only design, execute: scoped implementation).",
        parameters: SubagentParamsSchema,
      }),
    );
  }

  return base;
}

export function buildSubagentTools(role: "explore" | "architect" | "execute"): ChatCompletionTool[] {
  const all = buildCoreToolDefinitions(false);
  if (role === "execute") {
    return all.filter((t) => t.type === "function" && t.function.name !== "ask_user");
  }
  const readOnlyNames = new Set(["view_file", "list_dir", "search", "web_search"]);
  return all.filter((t) => t.type === "function" && readOnlyNames.has(t.function.name));
}

export function normalizeComposioToolsForOpenAi(rawTools: Record<string, unknown>[]): ChatCompletionTool[] {
  const out: ChatCompletionTool[] = [];
  for (const t of rawTools) {
    if (t.type === "function" && t.function && typeof t.function === "object") {
      out.push(t as unknown as ChatCompletionTool);
      continue;
    }
    const fn = t as {
      slug?: string;
      name?: string;
      description?: string;
      inputParameters?: Record<string, unknown>;
      parameters?: Record<string, unknown>;
    };
    const name = fn.slug || fn.name;
    if (!name) continue;
    out.push({
      type: "function",
      function: {
        name,
        description: fn.description || `Composio meta-tool ${name}`,
        parameters: (fn.parameters || fn.inputParameters || {
          type: "object",
          properties: {},
        }) as Record<string, unknown>,
      },
    });
  }
  return out;
}

export async function executeDirectExecutionTool(
  exec: ExecutionDriver,
  toolName: string,
  args: Record<string, unknown>,
  allowVision: boolean,
): Promise<{
  output: unknown;
  imageAttachment?: { path: string; mime: string; dataUrl: string };
}> {
  switch (toolName) {
    case "view_file": {
      const parsed = ViewFileParamsSchema.parse(args);
      const res = await exec.viewFile(parsed.path, {
        startLine: parsed.startLine ?? undefined,
        endLine: parsed.endLine ?? undefined,
        allowVision,
      });
      if (res.kind === "image") {
        return {
          output: {
            kind: "image",
            path: res.path,
            mime: res.mime,
            sizeBytes: res.sizeBytes,
            note: "Image attached as multimodal user content immediately following this tool result.",
          },
          imageAttachment: {
            path: res.path,
            mime: res.mime,
            dataUrl: res.dataUrl,
          },
        };
      }
      return { output: res };
    }
    case "write_file": {
      const parsed = WriteFileParamsSchema.parse(args);
      return { output: await exec.writeFile(parsed.path, parsed.content) };
    }
    case "replace_file_content": {
      const parsed = ReplaceFileContentParamsSchema.parse(args);
      return {
        output: await exec.replaceFileContent(parsed.path, parsed.target, parsed.replacement),
      };
    }
    case "multi_replace_file_content": {
      const parsed = MultiReplaceFileContentParamsSchema.parse(args);
      return { output: await exec.multiReplaceFileContent(parsed.path, parsed.edits) };
    }
    case "list_dir": {
      const parsed = ListDirParamsSchema.parse(args);
      return { output: await exec.listDir(parsed.path ?? undefined, parsed.depth ?? undefined) };
    }
    case "search": {
      const parsed = SearchParamsSchema.parse(args);
      return {
        output: await exec.search(parsed.query, {
          path: parsed.path ?? undefined,
          isRegex: parsed.isRegex ?? undefined,
          glob: parsed.glob ?? undefined,
        }),
      };
    }
    case "command_status": {
      const parsed = CommandStatusParamsSchema.parse(args);
      return { output: await exec.getCommandStatus(parsed.commandId, parsed.waitSecs ?? undefined) };
    }
    case "send_command_input": {
      const parsed = SendCommandInputParamsSchema.parse(args);
      return {
        output: await exec.sendCommandInput(parsed.commandId, parsed.input, parsed.eof ?? undefined),
      };
    }
    case "kill_command": {
      const parsed = KillCommandParamsSchema.parse(args);
      return { output: await exec.killCommand(parsed.commandId) };
    }
    default:
      throw new Error(`Unsupported direct execution tool: ${toolName}`);
  }
}
