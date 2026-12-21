import type { ToolDisplayDto, ToolIcon } from "./schemas.ts";
import { basenameOfPath, classifyViewerKind, createWorkspacePathNormalizer } from "./view.ts";

export type { ToolIcon };
export type ToolDisplayInfo = ToolDisplayDto;

const genericNormalizePath = createWorkspacePathNormalizer();

const WORKSPACE_WRITE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "write_file",
  "replace_file_content",
  "multi_replace_file_content",
]);

export function isWorkspaceWriteTool(toolName: string): boolean {
  return WORKSPACE_WRITE_TOOL_NAMES.has(toolName);
}

/** Infer structured UI display metadata for any Orch or Composio meta-tool call. */
export function inferToolDisplay(
  toolName: string,
  args: Record<string, unknown> | undefined,
  normalizePath: (p: string) => string = genericNormalizePath,
): ToolDisplayDto {
  const rawPath = typeof args?.path === "string" ? args.path : null;
  const relPath = rawPath ? normalizePath(rawPath) : null;
  const filename = relPath ? basenameOfPath(relPath) : null;

  const startLine = typeof args?.startLine === "number" ? args.startLine : null;
  const endLine = typeof args?.endLine === "number" ? args.endLine : null;
  const lineRange =
    startLine != null
      ? endLine != null
        ? `L${startLine}-${endLine}`
        : `L${startLine}+`
      : null;

  switch (toolName) {
    case "view_file": {
      const isImage = Boolean(relPath && classifyViewerKind(relPath) === "image");
      return {
        label: isImage ? "Viewed" : "Read",
        activeLabel: isImage ? "Viewing" : "Reading",
        icon: "file",
        filename,
        fullPath: relPath,
        lineRange,
        opensArtifact: Boolean(relPath),
      };
    }
    case "replace_file_content":
    case "multi_replace_file_content":
      return {
        label: "Edited",
        activeLabel: "Editing",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: Boolean(relPath),
      };
    case "write_file":
      return {
        label: "Wrote",
        activeLabel: "Writing",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: Boolean(relPath),
      };
    case "list_dir":
      return {
        label: "Listed directory",
        activeLabel: "Listing directory",
        icon: "folder",
        fullPath: relPath,
        targetText: relPath,
        opensArtifact: false,
      };
    case "search":
      return {
        label: "Searched workspace",
        activeLabel: "Searching workspace",
        icon: "search",
        targetText: (typeof args?.query === "string" ? args.query : null) ?? relPath,
        opensArtifact: false,
      };
    case "run_command":
      return {
        label: "Ran command",
        activeLabel: "Running command",
        icon: "terminal",
        targetText:
          typeof args?.command === "string"
            ? args.command.split("\n")[0]!.slice(0, 120)
            : null,
        opensArtifact: false,
      };
    case "command_status":
      return {
        label: "Checked command",
        activeLabel: "Checking command",
        icon: "terminal",
        targetText: typeof args?.commandId === "string" ? args.commandId : null,
        opensArtifact: false,
      };
    case "send_command_input":
      return {
        label: "Sent input",
        activeLabel: "Sending input",
        icon: "terminal",
        targetText: typeof args?.commandId === "string" ? args.commandId : null,
        opensArtifact: false,
      };
    case "kill_command":
      return {
        label: "Stopped command",
        activeLabel: "Stopping command",
        icon: "terminal",
        targetText: typeof args?.commandId === "string" ? args.commandId : null,
        opensArtifact: false,
      };
    case "web_search":
      return {
        label: "Searched web",
        activeLabel: "Searching web",
        icon: "globe",
        targetText: typeof args?.query === "string" ? args.query : null,
        opensArtifact: false,
      };
    case "ask_user":
      return {
        label: "Asked user",
        activeLabel: "Waiting for answer",
        icon: "cpu",
        targetText: typeof args?.question === "string" ? args.question.slice(0, 80) : null,
        opensArtifact: false,
      };
    case "subagent":
      return {
        label: "Subagent",
        activeLabel: "Running subagent",
        icon: "cpu",
        targetText:
          typeof args?.role === "string"
            ? `${args.role}: ${typeof args?.task === "string" ? args.task.slice(0, 60) : ""}`
            : null,
        opensArtifact: false,
      };
    default: {
      if (toolName.startsWith("COMPOSIO_")) {
        return {
          label: toolName === "COMPOSIO_SEARCH_TOOLS" ? "Integration lookup" : "Integration action",
          activeLabel: "Calling integration",
          icon: "book",
          connector: typeof args?.toolkit === "string" ? args.toolkit.toLowerCase() : null,
          targetText: toolName,
          opensArtifact: false,
        };
      }
      return {
        label: toolName,
        activeLabel: `Running ${toolName}`,
        icon: "cpu",
        targetText: relPath,
        opensArtifact: false,
      };
    }
  }
}
