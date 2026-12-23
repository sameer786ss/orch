import type { ExecutionDriver } from "@orch/exec";
import type {
  ComposioMetaToolsResponseDto,
  TaskStepDto,
  ThreadStatusDto,
  WebSearchArgsDto,
  WebSearchResponseDto,
} from "@orch/protocol";
import type {
  ChatCompletionContentPart,
  ChatCompletionTool,
} from "openai/resources/chat/completions";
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
  startLine: z.number().int().min(1).optional().describe("1-based start line for text files."),
  endLine: z.number().int().min(1).optional().describe("1-based inclusive end line for text files."),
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
  path: z.string().optional().describe("Directory path relative to workspace root (default '.')."),
  depth: z.number().int().min(1).max(8).optional().describe("Max directory traversal depth."),
});

export const RunCommandParamsSchema = z.object({
  command: z.string().min(1).describe("Shell command to run inside the workspace."),
  cwd: z.string().optional().describe("Optional relative working directory."),
});

export const CommandStatusParamsSchema = z.object({
  commandId: z.string().min(1).describe("Command ID returned by detached run_command."),
  waitSecs: z
    .number()
    .int()
    .min(0)
    .max(30)
    .optional()
    .describe("Optional seconds to wait for completion (0-30)."),
});

export const SendCommandInputParamsSchema = z.object({
  commandId: z.string().min(1).describe("Running background command ID."),
  input: z.string().describe("Text to write to stdin (include '\\n' if pressing Enter)."),
  eof: z.boolean().optional().describe("Close stdin after writing when true."),
});

export const KillCommandParamsSchema = z.object({
  commandId: z.string().min(1).describe("Running background command ID to terminate."),
});

export const WebSearchToolParamsSchema = z.object({
  query: z.string().min(1).describe("Web search query."),
  topic: z.enum(["general", "news", "finance"]).optional(),
  includeDomains: z.array(z.string()).optional(),
  excludeDomains: z.array(z.string()).optional(),
});

export const AskUserParamsSchema = z.object({
  question: z.string().min(1).describe("Clear question to ask the user."),
  options: z
    .array(z.string().min(1))
    .max(4)
    .optional()
    .describe("Optional short quick-reply options (up to 4)."),
  allowFreeText: z
    .boolean()
    .optional()
    .describe("Whether the user can type a custom reply (default true)."),
});

export const TaskStepStatusParamSchema = z.enum([
  "pending",
  "in_progress",
  "completed",
  "failed",
]);

export const TaskStepInputSchema = z.object({
  id: z.string().min(1).describe("Unique step identifier."),
  title: z.string().min(1).describe("Short imperative step title."),
  status: TaskStepStatusParamSchema.describe("Current step status."),
});

export const UpdateStatusParamsSchema = z.object({
  action: z
    .enum(["set", "add", "update", "remove", "clear"])
    .describe(
      "Status operation: 'set' replaces all steps; 'add' appends steps; 'update' modifies step(s) or title; 'remove' deletes step(s) by id; 'clear' removes the status dock.",
    ),
  title: z.string().min(1).optional().describe("Optional overall task title."),
  steps: z.array(TaskStepInputSchema).optional().describe("Steps for 'set', 'add', or batch 'update'."),
  stepId: z.string().min(1).optional().describe("Target step id for 'update' or 'remove'."),
  stepIds: z.array(z.string().min(1)).optional().describe("Target step ids for batch 'remove'."),
  stepTitle: z.string().min(1).optional().describe("New step title for 'update'."),
  stepStatus: TaskStepStatusParamSchema.optional().describe("New step status for 'update'."),
});

export type UpdateStatusParams = z.infer<typeof UpdateStatusParamsSchema>;

export function applyStatusUpdate(
  current: ThreadStatusDto | null,
  params: UpdateStatusParams,
): ThreadStatusDto | null {
  switch (params.action) {
    case "clear":
      return null;
    case "set": {
      const steps = params.steps ?? [];
      if (steps.length === 0) return null;
      const deduped: TaskStepDto[] = [];
      for (const s of steps) {
        const idx = deduped.findIndex((existing) => existing.id === s.id);
        const entry = { id: s.id, title: s.title, status: s.status };
        if (idx >= 0) deduped[idx] = entry;
        else deduped.push(entry);
      }
      return {
        title: params.title ?? null,
        steps: deduped,
      };
    }
    case "add": {
      const incoming: TaskStepDto[] = params.steps ? [...params.steps] : [];
      if (params.stepId && params.stepTitle) {
        incoming.push({
          id: params.stepId,
          title: params.stepTitle,
          status: params.stepStatus ?? "pending",
        });
      }
      if (incoming.length === 0) {
        throw new Error("'add' requires steps (or stepId and stepTitle).");
      }
      const nextSteps = [...(current?.steps ?? [])];
      for (const item of incoming) {
        const idx = nextSteps.findIndex((s) => s.id === item.id);
        if (idx >= 0) {
          nextSteps[idx] = { id: item.id, title: item.title, status: item.status };
        } else {
          nextSteps.push({ id: item.id, title: item.title, status: item.status });
        }
      }
      return {
        title: params.title ?? current?.title ?? null,
        steps: nextSteps,
      };
    }
    case "update": {
      if (!current) {
        throw new Error("No active status to update. Use action 'set' or 'add' first.");
      }
      const nextSteps = [...current.steps];
      let touched = false;
      if (params.stepId) {
        const idx = nextSteps.findIndex((s) => s.id === params.stepId);
        if (idx < 0) {
          throw new Error(`Step not found: ${params.stepId}`);
        }
        const prev = nextSteps[idx]!;
        nextSteps[idx] = {
          id: prev.id,
          title: params.stepTitle ?? prev.title,
          status: params.stepStatus ?? prev.status,
        };
        touched = true;
      }
      if (params.steps) {
        for (const patch of params.steps) {
          const idx = nextSteps.findIndex((s) => s.id === patch.id);
          if (idx < 0) {
            throw new Error(`Step not found: ${patch.id}`);
          }
          nextSteps[idx] = { id: patch.id, title: patch.title, status: patch.status };
          touched = true;
        }
      }
      if (!touched && params.title === undefined) {
        throw new Error("'update' requires stepId, steps, or title.");
      }
      return {
        title: params.title ?? current.title ?? null,
        steps: nextSteps,
      };
    }
    case "remove": {
      if (!current) return null;
      const idsToRemove = new Set<string>(params.stepIds ?? []);
      if (params.stepId) idsToRemove.add(params.stepId);
      if (idsToRemove.size === 0) {
        throw new Error("'remove' requires stepId or stepIds.");
      }
      const nextSteps = current.steps.filter((s) => !idsToRemove.has(s.id));
      if (nextSteps.length === 0) return null;
      return {
        title: params.title ?? current.title ?? null,
        steps: nextSteps,
      };
    }
  }
}

/** Builds a standard Draft-7 JSON Schema function tool compatible with OpenAI and OpenAI-compatible gateways. */
function functionTool(options: {
  name: string;
  description: string;
  parameters: z.ZodType;
}): ChatCompletionTool {
  const schema = z.toJSONSchema(options.parameters, {
    target: "draft-7",
    io: "input",
  }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    type: "function",
    function: {
      name: options.name,
      description: options.description,
      parameters: schema,
    },
  };
}

export function buildCoreToolDefinitions(): ChatCompletionTool[] {
  return [
    functionTool({
      name: "view_file",
      description:
        "Inspect a workspace file. Returns line-numbered text (with optional startLine/endLine) or multimodal image content for vision models.",
      parameters: ViewFileParamsSchema,
    }),
    functionTool({
      name: "write_file",
      description: "Create a new file or overwrite an existing file in the workspace.",
      parameters: WriteFileParamsSchema,
    }),
    functionTool({
      name: "replace_file_content",
      description: "Replace one exact unique substring inside a workspace file.",
      parameters: ReplaceFileContentParamsSchema,
    }),
    functionTool({
      name: "multi_replace_file_content",
      description: "Atomically apply multiple non-overlapping exact replacements in a workspace file.",
      parameters: MultiReplaceFileContentParamsSchema,
    }),
    functionTool({
      name: "list_dir",
      description: "List files and subdirectories inside the workspace.",
      parameters: ListDirParamsSchema,
    }),
    functionTool({
      name: "run_command",
      description:
        "Execute a shell command in the workspace (also use for code search via rg/grep/find). Waits up to 30 seconds in foreground, then detaches and returns a commandId.",
      parameters: RunCommandParamsSchema,
    }),
    functionTool({
      name: "command_status",
      description: "Check output and exit status of a detached background command.",
      parameters: CommandStatusParamsSchema,
    }),
    functionTool({
      name: "send_command_input",
      description: "Send stdin text (or EOF) to a running background command.",
      parameters: SendCommandInputParamsSchema,
    }),
    functionTool({
      name: "kill_command",
      description: "Terminate a running background command.",
      parameters: KillCommandParamsSchema,
    }),
    functionTool({
      name: "web_search",
      description: "Search the web via Tavily (basic search, up to 5 URLs).",
      parameters: WebSearchToolParamsSchema,
    }),
    functionTool({
      name: "ask_user",
      description:
        "Ask the user a clarifying question (optionally with quick-reply options) and pause until they respond.",
      parameters: AskUserParamsSchema,
    }),
    functionTool({
      name: "update_status",
      description:
        "Manage the live task steps status docked to the user's input bar. Use a single tool to set, add, update, remove, or clear status.",
      parameters: UpdateStatusParamsSchema,
    }),
  ];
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

export function parseToolCallArguments(rawArgs: string | undefined): {
  args: Record<string, unknown>;
  error: string | null;
} {
  if (!rawArgs) return { args: {}, error: null };
  try {
    const decoded = JSON.parse(rawArgs);
    if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
      return { args: decoded as Record<string, unknown>, error: null };
    }
    return { args: {}, error: "Tool arguments must be a JSON object." };
  } catch (err) {
    return {
      args: {},
      error:
        err instanceof Error
          ? `Invalid tool JSON arguments: ${err.message}`
          : "Invalid tool JSON arguments.",
    };
  }
}

export function appendMultimodalFollowup(
  followups: ChatCompletionContentPart[],
  imageAttachment?: { path: string; mime: string; dataUrl: string },
): void {
  if (!imageAttachment) return;
  followups.push({
    type: "text",
    text: `[Attached image from view_file: ${imageAttachment.path}]`,
  });
  followups.push({
    type: "image_url",
    image_url: { url: imageAttachment.dataUrl },
  });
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
        startLine: parsed.startLine,
        endLine: parsed.endLine,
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
      return { output: await exec.listDir(parsed.path, parsed.depth) };
    }
    case "command_status": {
      const parsed = CommandStatusParamsSchema.parse(args);
      return { output: await exec.getCommandStatus(parsed.commandId, parsed.waitSecs) };
    }
    case "send_command_input": {
      const parsed = SendCommandInputParamsSchema.parse(args);
      return {
        output: await exec.sendCommandInput(parsed.commandId, parsed.input, parsed.eof),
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
