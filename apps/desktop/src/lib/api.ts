import type {
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudProjectDto,
  ConnectorDto,
  DictationEvent,
  FileEntry,
  GithubAccountDto,
  GithubReposPageResponse,
  SessionPageResponse,
  SessionPatch,
  TerminalEvent,
  UserDisplay,
} from "./generated";
import { platform, type PlatformAttachmentInput } from "./platform";

export type { PlatformAttachmentInput };
export type HistoryAction = "back" | "forward" | "reload" | "stop";

export function getAuthUser(): Promise<UserDisplay | null> {
  return platform.getAuthUser();
}

export function signInWithGoogle(): Promise<void> {
  return platform.signInWithGoogle();
}

export function signOutAuth(): Promise<void> {
  return platform.signOutAuth();
}

export function setWorkspace(path: string): Promise<string> {
  return platform.setWorkspace(path);
}

export function createLocalWorkspace(parentDir: string, folderName: string, initGit: boolean): Promise<string> {
  return platform.createLocalWorkspace(parentDir, folderName, initGit);
}

export function activateCloudProject(project: CloudProjectDto): Promise<void> {
  return platform.activateCloudProject(project);
}

export function listCloudProjects(): Promise<CloudProjectDto[]> {
  return platform.listCloudProjects();
}

export function openCloudProject(repoUrl: string): Promise<CloudProjectDto> {
  return platform.openCloudProject(repoUrl);
}

export function createCloudProject(
  name: string,
  description: string | null,
  privateRepo: boolean
): Promise<CloudProjectDto> {
  return platform.createCloudProject(name, description, privateRepo);
}

export function deleteCloudProject(projectId: string, workspaceUri: string): Promise<void> {
  return platform.deleteCloudProject(projectId, workspaceUri);
}

export function deleteLocalWorkspace(workspacePath: string): Promise<void> {
  return platform.deleteLocalWorkspace(workspacePath);
}

export function listSessionsForWorkspace(
  workspacePath: string,
  limit = 50,
  cursor?: string | null
): Promise<SessionPageResponse> {
  return platform.listSessionsForWorkspace(workspacePath, limit, cursor);
}

export function getBootstrap(): Promise<BootstrapResponse> {
  return platform.getBootstrap();
}

export function getBudget(): Promise<BudgetDto> {
  return platform.getBudget();
}

export function resetSession(): Promise<SessionPatch> {
  return platform.resetSession();
}

export function loadSession(sessionId: string, limit = 50): Promise<SessionPatch> {
  return platform.loadSession(sessionId, limit);
}

export function loadEarlierSession(sessionId: string, limit = 50): Promise<SessionPatch> {
  return platform.loadEarlierSession(sessionId, limit);
}

export function clearSession(sessionId: string): Promise<void> {
  return platform.clearSession(sessionId);
}

export function getUserPref(key: string, scoped = false): Promise<string | null> {
  return platform.getUserPref(key, scoped);
}

export function setUserPref(key: string, value: string, scoped = false): Promise<void> {
  return platform.setUserPref(key, value, scoped);
}

export function startChat(
  sessionId: string,
  model: string,
  prompt: string,
  attachments: PlatformAttachmentInput[],
  thinkingEffort: string,
  onEvent: (patch: SessionPatch) => void
): Promise<void> {
  return platform.startChat(sessionId, model, prompt, attachments, thinkingEffort, onEvent);
}

export function streamCloudSession(
  sessionId: string,
  onEvent: (patch: SessionPatch) => void
): Promise<void> {
  return platform.streamCloudSession(sessionId, onEvent);
}

export function cancelChat(sessionId: string): Promise<void> {
  return platform.cancelChat(sessionId);
}

export function listWorkspaceFiles(query: string, limit = 100): Promise<FileEntry[]> {
  return platform.listWorkspaceFiles(query, limit);
}

export function listWorkspaceDir(path = ""): Promise<CloudDirListing> {
  return platform.listWorkspaceDir(path);
}

export function readTextFile(path: string): Promise<CloudFileContent> {
  return platform.readTextFile(path);
}

export function readBinaryFile(path: string): Promise<ArrayBuffer> {
  return platform.readBinaryFile(path);
}

export function startDictation(onEvent: (evt: DictationEvent) => void): Promise<void> {
  return platform.startDictation(onEvent);
}

export function stopDictation(): Promise<void> {
  return platform.stopDictation();
}

export function terminalOpen(
  id: string,
  cols: number,
  rows: number,
  onEvent: (evt: TerminalEvent) => void
): Promise<void> {
  return platform.terminalOpen(id, cols, rows, onEvent);
}

export function terminalWrite(id: string, data: string): Promise<void> {
  return platform.terminalWrite(id, data);
}

export function terminalResize(id: string, cols: number, rows: number): Promise<void> {
  return platform.terminalResize(id, cols, rows);
}

export function terminalClose(id: string): Promise<void> {
  return platform.terminalClose(id);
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
  return platform.listConnectors();
}

export function getGithubAccount(): Promise<GithubAccountDto | null> {
  return platform.getGithubAccount();
}

export function connectGithub(): Promise<void> {
  return platform.connectGithub();
}

export function disconnectGithubAccount(): Promise<void> {
  return platform.disconnectGithubAccount();
}

export function listGithubRepos(query: string, cursor?: string | null): Promise<GithubReposPageResponse> {
  return platform.listGithubRepos(query, cursor);
}

export function connectConnector(connectorId: string): Promise<void> {
  return platform.connectConnector(connectorId);
}

export function disconnectConnector(connectorId: string): Promise<void> {
  return platform.disconnectConnector(connectorId);
}

export function openExternal(url: string): Promise<void> {
  return platform.openExternal(url);
}

export type DocumentArtifactKind = "pdf" | "docx" | "xlsx" | "pptx";

export function reportError(message: string, kind?: string): Promise<void> {
  return platform.reportError(message, kind);
}
