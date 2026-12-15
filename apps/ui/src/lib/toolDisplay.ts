import {
  basenameOfPath,
  createWorkspacePathNormalizer,
} from "@orch/protocol";

export type ToolIcon =
  | "file"
  | "folder"
  | "terminal"
  | "search"
  | "globe"
  | "book"
  | "cpu"
  | "zapOff";

export interface ToolDisplayInfo {
  label: string;
  activeLabel: string;
  icon: ToolIcon;
  filename?: string | null;
  fullPath?: string | null;
  lineRange?: string | null;
  targetText?: string | null;
  connector?: string | null;
  opensArtifact: boolean;
}

const genericNormalizePath = createWorkspacePathNormalizer();

export function inferToolDisplay(
  toolName: string,
  args: Record<string, unknown> | undefined,
  normalizePath: (p: string) => string = genericNormalizePath,
): ToolDisplayInfo {
  const rawPath = typeof args?.path === "string" ? args.path : null;
  const relPath = rawPath ? normalizePath(rawPath) : null;
  const filename = relPath ? basenameOfPath(relPath) : null;

  const offset = typeof args?.offset === "number" ? args.offset : null;
  const limit = typeof args?.limit === "number" ? args.limit : null;
  const lineRange =
    offset != null
      ? limit != null
        ? `L${offset}-${offset + Math.max(limit - 1, 0)}`
        : `L${offset}+`
      : null;

  switch (toolName) {
    case "mastra_workspace_read_file":
    case "view":
      return {
        label: "Read",
        activeLabel: "Reading",
        icon: "file",
        filename,
        fullPath: relPath,
        lineRange,
        opensArtifact: Boolean(relPath),
      };
    case "mastra_workspace_edit_file":
    case "mastra_workspace_apply_patch":
    case "mastra_workspace_ast_edit":
      return {
        label: "Edited",
        activeLabel: "Editing",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: Boolean(relPath),
      };
    case "mastra_workspace_write_file":
      return {
        label: "Wrote",
        activeLabel: "Writing",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: Boolean(relPath),
      };
    case "mastra_workspace_delete":
      return {
        label: "Deleted",
        activeLabel: "Deleting",
        icon: "file",
        filename,
        fullPath: relPath,
        opensArtifact: false,
      };
    case "mastra_workspace_execute_command":
    case "mastra_workspace_get_process_output":
    case "mastra_workspace_kill_process":
      return {
        label:
          toolName === "mastra_workspace_kill_process"
            ? "Stopped process"
            : toolName === "mastra_workspace_get_process_output"
              ? "Checked process"
              : "Ran command",
        activeLabel:
          toolName === "mastra_workspace_kill_process"
            ? "Stopping process"
            : toolName === "mastra_workspace_get_process_output"
              ? "Checking process"
              : "Running",
        icon: "terminal",
        targetText:
          typeof args?.description === "string"
            ? args.description
            : typeof args?.command === "string"
              ? args.command.split("\n")[0]!.slice(0, 100)
              : null,
        opensArtifact: false,
      };
    case "mastra_workspace_grep":
      return {
        label: "Searched code",
        activeLabel: "Searching code",
        icon: "search",
        targetText: (typeof args?.pattern === "string" ? args.pattern : null) ?? relPath,
        opensArtifact: false,
      };
    case "mastra_workspace_list_files":
    case "mastra_workspace_file_stat":
    case "mastra_workspace_mkdir":
      return {
        label: toolName === "mastra_workspace_mkdir" ? "Created directory" : "Listed directory",
        activeLabel: toolName === "mastra_workspace_mkdir" ? "Creating directory" : "Listing",
        icon: "folder",
        targetText: (typeof args?.pattern === "string" ? args.pattern : null) ?? relPath,
        opensArtifact: false,
      };
    case "mastra_workspace_search":
    case "mastra_workspace_index":
      return {
        label: "Workspace search",
        activeLabel: "Searching workspace",
        icon: "search",
        targetText: typeof args?.query === "string" ? args.query : relPath,
        opensArtifact: false,
      };
    case "web_search":
      return {
        label: "Web search",
        activeLabel: "Searching web",
        icon: "globe",
        targetText: typeof args?.query === "string" ? args.query : null,
        opensArtifact: false,
      };
    case "connector_search":
    case "connector_execute": {
      const slug =
        typeof args?.slug === "string"
          ? args.slug
          : typeof args?.toolkit === "string"
            ? args.toolkit
            : undefined;
      const connector = slug ? slug.split("_")[0]?.toLowerCase() ?? null : null;
      return {
        label: toolName === "connector_search" ? "Integration lookup" : "Integration action",
        activeLabel: "Calling integration",
        icon: "book",
        connector,
        targetText: slug ?? (typeof args?.query === "string" ? args.query : null),
        opensArtifact: false,
      };
    }
    case "subagent":
      return {
        label: "Subagent",
        activeLabel: "Running subagent",
        icon: "cpu",
        targetText:
          typeof args?.agentType === "string"
            ? `${args.agentType}: ${typeof args?.task === "string" ? args.task.slice(0, 60) : ""}`
            : null,
        opensArtifact: false,
      };
    case "submit_plan":
      return {
        label: "Submitted plan",
        activeLabel: "Submitting plan",
        icon: "book",
        filename,
        fullPath: relPath,
        opensArtifact: Boolean(relPath),
      };
    case "ask_user":
      return {
        label: "Asked user",
        activeLabel: "Waiting for answer",
        icon: "cpu",
        targetText: typeof args?.question === "string" ? args.question.slice(0, 80) : null,
        opensArtifact: false,
      };
    case "task_write":
    case "task_update":
    case "task_complete":
    case "task_check":
      return {
        label: "Updated tasks",
        activeLabel: "Updating tasks",
        icon: "book",
        opensArtifact: false,
      };
    default:
      return {
        label: toolName,
        activeLabel: `Running ${toolName}`,
        icon: "cpu",
        targetText: relPath,
        opensArtifact: false,
      };
  }
}
