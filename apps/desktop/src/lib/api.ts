import { invoke, Channel } from "@tauri-apps/api/core";
import type {
  ActiveTurnView,
  AttachmentView,
  BootstrapResponse,
  BudgetDto,
  ChatMessageView,
  ClientLimits,
  CloudDirListing,
  CloudFileContent,
  CloudProjectDto,
  CloudTreeEntry,
  ConnectorDto,
  DesktopAttachmentInput,
  DictationEvent,
  FileEntry,
  GithubAccountDto,
  GithubRepoDto,
  GithubReposPageResponse,
  MessageItemView,
  MessageRole,
  ModelInfo,
  SessionPageResponse,
  SessionPatch,
  SessionSummary,
  TerminalEvent,
  ToolDisplayInfo,
  ToolIcon,
  ToolStatus,
  TurnUsage,
  UserDisplay,
  UserEvent,
} from "./generated";

export type Role = MessageRole;
export type MessageItem = MessageItemView;
export type ChatMessage = ChatMessageView;
export type Budget = BudgetDto;
export type TreeEntry = CloudTreeEntry;
export type DirListing = CloudDirListing;
export type FileContent = CloudFileContent;
export type AttachmentRef = DesktopAttachmentInput;

export type {
  ActiveTurnView,
  AttachmentView,
  BootstrapResponse,
  ClientLimits,
  CloudProjectDto,
  ConnectorDto,
  DictationEvent,
  FileEntry,
  GithubAccountDto,
  GithubRepoDto,
  GithubReposPageResponse,
  ModelInfo,
  SessionPageResponse,
  SessionPatch,
  SessionSummary,
  TerminalEvent,
  ToolDisplayInfo,
  ToolIcon,
  ToolStatus,
  TurnUsage,
  UserDisplay,
  UserEvent,
};

export type HistoryAction = "back" | "forward" | "reload" | "stop";

export function getAuthUser(): Promise<UserDisplay | null> {
  return invoke("get_auth_user");
}

export function getOAuthUrl(redirectTo?: string): Promise<string> {
  return invoke("get_oauth_url", redirectTo ? { redirectTo } : {});
}

export function signOutAuth(): Promise<void> {
  return invoke("sign_out_auth");
}

export function setWorkspace(path: string): Promise<string> {
  return invoke("set_workspace", { path });
}

export function createLocalWorkspace(parentDir: string, folderName: string, initGit: boolean): Promise<string> {
  return invoke("create_local_workspace", { parentDir, folderName, initGit });
}

export function activateCloudProject(project: CloudProjectDto): Promise<void> {
  return invoke("activate_cloud_project", { project });
}

export function listCloudProjects(): Promise<CloudProjectDto[]> {
  return invoke("list_cloud_projects");
}

export function openCloudProject(repoUrl: string): Promise<CloudProjectDto> {
  return invoke("open_cloud_project", { repoUrl });
}

export function createCloudProject(
  name: string,
  description: string | null,
  privateRepo: boolean
): Promise<CloudProjectDto> {
  return invoke("create_cloud_project", { name, description, private: privateRepo });
}

export function deleteCloudProject(projectId: string, workspaceUri: string): Promise<void> {
  return invoke("delete_cloud_project", { projectId, workspaceUri });
}

export function deleteLocalWorkspace(workspacePath: string): Promise<void> {
  return invoke("delete_local_workspace", { workspacePath });
}

export function listSessionsForWorkspace(
  workspacePath: string,
  limit = 50,
  cursor?: string | null
): Promise<SessionPageResponse> {
  return invoke("list_sessions_for_workspace", {
    workspacePath,
    limit,
    cursor: cursor ?? null,
  });
}

export function getBootstrap(): Promise<BootstrapResponse> {
  return invoke("get_bootstrap");
}

export function getBudget(): Promise<Budget> {
  return invoke("get_budget");
}

export function resetSession(): Promise<SessionPatch> {
  return invoke("reset_session");
}

export function loadSession(sessionId: string, limit = 50): Promise<SessionPatch> {
  return invoke("load_session", { sessionId, limit });
}

export function loadEarlierSession(sessionId: string, limit = 50): Promise<SessionPatch> {
  return invoke("load_earlier_session", { sessionId, limit });
}

export function clearSession(sessionId: string): Promise<void> {
  return invoke("clear_session", { sessionId });
}

export function getUserPref(key: string, scoped = false): Promise<string | null> {
  return invoke("get_user_pref", { key, scoped });
}

export function setUserPref(key: string, value: string, scoped = false): Promise<void> {
  return invoke("set_user_pref", { key, value, scoped });
}

export function startChat(
  sessionId: string,
  model: string,
  prompt: string,
  attachments: AttachmentRef[],
  activeConnectors: string[],
  thinkingEffort: string,
  onEvent: (patch: SessionPatch) => void
): Promise<void> {
  const channel = new Channel<SessionPatch>();
  channel.onmessage = onEvent;
  return invoke("start_chat", {
    sessionId,
    model,
    prompt,
    attachments,
    activeConnectors,
    thinkingEffort,
    onEvent: channel,
  });
}

export function streamCloudSession(
  sessionId: string,
  onEvent: (patch: SessionPatch) => void
): Promise<void> {
  const channel = new Channel<SessionPatch>();
  channel.onmessage = onEvent;
  return invoke("stream_cloud_session", { sessionId, onEvent: channel });
}

export function cancelChat(sessionId: string): Promise<void> {
  return invoke("cancel_chat", { sessionId });
}

export function listWorkspaceFiles(query: string, limit = 100): Promise<FileEntry[]> {
  return invoke("list_workspace_files", { query, limit });
}

export function listWorkspaceDir(path = ""): Promise<DirListing> {
  return invoke("list_workspace_dir", { path });
}

export function readTextFile(path: string): Promise<FileContent> {
  return invoke("read_text_file", { path });
}

export function readBinaryFile(path: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>("read_binary_file", { path });
}

export function startDictation(onEvent: (evt: DictationEvent) => void): Promise<void> {
  const channel = new Channel<DictationEvent>();
  channel.onmessage = onEvent;
  return invoke("start_dictation", { onEvent: channel });
}

export function stopDictation(): Promise<void> {
  return invoke("stop_dictation");
}

export function terminalOpen(
  id: string,
  cols: number,
  rows: number,
  onEvent: (evt: TerminalEvent) => void
): Promise<void> {
  const channel = new Channel<TerminalEvent>();
  channel.onmessage = onEvent;
  return invoke("terminal_open", { id, cols, rows, onEvent: channel });
}

export function terminalWrite(id: string, data: string): Promise<void> {
  return invoke("terminal_write", { id, data });
}

export function terminalResize(id: string, cols: number, rows: number): Promise<void> {
  return invoke("terminal_resize", { id, cols, rows });
}

export function terminalClose(id: string): Promise<void> {
  return invoke("terminal_close", { id });
}

export function webviewNavigate(label: string, url: string): Promise<void> {
  return invoke("webview_navigate", { label, url });
}

export function webviewHistory(label: string, action: HistoryAction): Promise<void> {
  return invoke("webview_history", { label, action });
}

export function webviewClose(label: string): Promise<void> {
  return invoke("webview_close", { label });
}

export function errorMessage(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function newId(): string {
  return crypto.randomUUID();
}

export function formatRelativeTime(ts?: number): string {
  if (!ts) return "now";
  const sec = Math.abs(Math.round((Date.now() - ts) / 1000));
  if (sec < 45) return "now";
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))}m`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h`;
  if (sec < 604800) return `${Math.round(sec / 86400)}d`;
  if (sec < 2592000) return `${Math.round(sec / 604800)}w`;
  if (sec < 31536000) return `${Math.round(sec / 2592000)}mo`;
  return `${Math.round(sec / 31536000)}y`;
}

export function listConnectors(): Promise<ConnectorDto[]> {
  return invoke("list_connectors");
}

export function getGithubAccount(): Promise<GithubAccountDto | null> {
  return invoke("get_github_account");
}

export function getGithubConnectUrl(): Promise<string> {
  return invoke("get_github_connect_url");
}

export function disconnectGithubAccount(): Promise<void> {
  return invoke("disconnect_github_account");
}

export function listGithubRepos(query: string, cursor?: string | null): Promise<GithubReposPageResponse> {
  return invoke("list_github_repos", { query, cursor: cursor ?? null });
}

export function getConnectorAuthUrl(connectorId: string): Promise<string> {
  return invoke("get_connector_auth_url", { connectorId });
}

export function disconnectConnector(connectorId: string): Promise<void> {
  return invoke("disconnect_connector", { connectorId });
}

export type DocumentArtifactKind = "pdf" | "docx" | "xlsx" | "pptx";

export function reportError(message: string, kind?: string): Promise<void> {
  return invoke("report_error", { message, kind });
}
