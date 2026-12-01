import type {
  AttachmentView,
  BlobRef,
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudFileListResponse,
  CloudProjectDto,
  DictationEvent,
  SessionPageResponse,
  SessionPatch,
  UserEvent,
} from "../generated";
export type { DictationEvent };

export type OrchTarget = "local" | "cloud";

export interface OrchClient {
  setCloudToken(token: string): Promise<void>;
  setLocalOrchd(baseUrl: string, token: string): Promise<void>;
  clearLocalOrchd(): Promise<void>;
  bootstrap(): Promise<BootstrapResponse>;
  budget(): Promise<BudgetDto>;
  connectorsList(): Promise<ConnectorDto[]>;
  connectorConnect(toolkit: string, platform: string): Promise<string>;
  connectorDisconnect(toolkit: string): Promise<void>;
  projectsList(target: OrchTarget): Promise<CloudProjectDto[]>;
  projectCreate(
    target: OrchTarget,
    name: string,
    path: string | null,
    repoUrl: string | null
  ): Promise<CloudProjectDto>;
  projectDelete(target: OrchTarget, projectId: string): Promise<void>;
  sessionsList(
    target: OrchTarget,
    workspace: string | null,
    limit: number | null,
    cursor: string | null
  ): Promise<SessionPageResponse>;
  sessionDelete(target: OrchTarget, sessionId: string): Promise<void>;
  sessionReset(): Promise<SessionPatch>;
  sessionLoad(target: OrchTarget, sessionId: string, limit: number): Promise<SessionPatch>;
  sessionLoadEarlier(target: OrchTarget, sessionId: string, limit: number): Promise<SessionPatch>;
  beginOptimisticTurn(
    runId: string,
    text: string,
    attachments: AttachmentView[]
  ): Promise<SessionPatch[]>;
  setTailError(message: string): Promise<SessionPatch>;
  stopSessionStream(): Promise<void>;
  chatCancel(target: OrchTarget, sessionId: string): Promise<void>;
  chatSend(
    target: OrchTarget,
    request: unknown,
    onPatch: (patch: SessionPatch) => void,
    onError?: (msg: string) => void
  ): Promise<void>;
  chatFollow(
    target: OrchTarget,
    sessionId: string,
    onPatch: (patch: SessionPatch) => void,
    onError?: (msg: string) => void
  ): Promise<void>;
  userEventsStart(target: OrchTarget, onEvent: (ev: UserEvent) => void): Promise<void>;
  userEventsStop(target: OrchTarget): Promise<void>;
  filesList(
    target: OrchTarget,
    workspace: string,
    query: string,
    limit: number
  ): Promise<CloudFileListResponse>;
  filesTree(target: OrchTarget, workspace: string, path: string): Promise<CloudDirListing>;
  fileReadText(target: OrchTarget, workspace: string, path: string): Promise<CloudFileContent>;
  fileReadBinary(target: OrchTarget, workspace: string, path: string): Promise<ArrayBuffer>;
  blobUpload(
    target: OrchTarget,
    bytes: ArrayBuffer,
    mimeType: string,
    name: string
  ): Promise<BlobRef>;
  blobDownload(target: OrchTarget, blobId: string): Promise<ArrayBuffer>;
  terminalOpen(
    target: OrchTarget,
    id: string,
    workspace: string,
    cols: number,
    rows: number,
    onEvent: (evt: TerminalEvent) => void
  ): Promise<void>;
  terminalWrite(id: string, data: string): Promise<void>;
  terminalResize(id: string, cols: number, rows: number): Promise<void>;
  terminalClose(id: string): Promise<void>;
  dictationStart(lang: string, onEvent: (evt: DictationEvent) => void): Promise<void>;
  dictationPushPcm(pcm16: ArrayBuffer): void;
  dictationStop(): void;
  dictationCancel(): void;
}

export interface UserDisplay {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  initial: string;
}

export interface ConnectorDto {
  id: string;
  name: string;
  description: string;
  category: string;
  iconUrl: string | null;
  connected: boolean;
  toolCount: number;
}

export interface FileEntry {
  path: string;
  name: string;
}

export interface DesktopAttachmentInput {
  path: string;
  name: string;
  isImage: boolean;
}

export interface DictationStreamBridge {
  start(onEvent: (evt: DictationEvent) => void): Promise<void>;
  pushPcm(pcm16: ArrayBuffer): void;
  stop(): void;
  cancel(): void;
}

export type TerminalEvent =
  | { type: "data"; data: string }
  | { type: "error"; message: string }
  | { type: "exit" };

export interface PlatformAttachmentInput extends DesktopAttachmentInput {
  file?: File;
  previewUrl?: string;
}

export interface LocalOrchdInfo {
  baseUrl: string;
  token: string;
  gatewayBaseUrl: string;
  scratchDir: string;
}

export interface UpdaterStatusSnapshot {
  status: "idle" | "checking" | "none" | "downloading" | "readyToRestart" | "installing" | "failed";
  version: string;
  percent: number;
  error: string | null;
}

export interface PlatformEvents {
  "auth-changed": { user: UserDisplay | null; error: string | null };
  "auth-error": { error: string };
  "cloud-event": UserEvent;
  "sessions-updated": undefined;
  "connector-changed": { error?: string | null };
  "file-written": { path?: string };
  "workspace-files-changed": undefined;
}

export type PlatformEventName = keyof PlatformEvents;

export interface PlatformShell {
  readonly isWeb: boolean;
  readonly platformTag: "web" | "desktop";
  initApp(emit: <K extends PlatformEventName>(name: K, payload: PlatformEvents[K]) => void): boolean;
  showMainWindow(): Promise<void>;
  getWindowControls(): PlatformAdapter["getWindowControls"] extends () => infer R ? R : never;
  subscribeShellEvent<K extends PlatformEventName>(
    name: K,
    handler: (payload: PlatformEvents[K]) => void
  ): Promise<() => void>;
  getLocalOrchd(): Promise<LocalOrchdInfo | null>;
  getGatewayBaseUrl(): Promise<string>;
  getGatewayToken(forceRefresh?: boolean): Promise<string>;
  getCurrentUserId(): string | null;
  getAuthUser(): Promise<UserDisplay | null>;
  signInWithGoogle(): Promise<void>;
  signOutAuth(): Promise<void>;
  resolveLocalDir(path: string): Promise<string>;
  createLocalWorkspace(parentDir: string, folderName: string, initGit: boolean): Promise<string>;
  readLocalFileBytes(path: string): Promise<{ bytes: Uint8Array; mimeType: string }>;
  pickDirectory(): Promise<string | null>;
  pickAttachmentFiles(options: {
    imagesOnly: boolean;
    imageExts: string[];
    docExts: string[];
    supportedExts: string[];
  }): Promise<PlatformAttachmentInput[]>;
  onAttachmentDrop(handler: (items: PlatformAttachmentInput[]) => void): Promise<() => void>;
  localFileUrl(path: string): string | null;
  startDictation(onEvent: (evt: DictationEvent) => void, bridge: DictationStreamBridge): Promise<void>;
  stopDictation(): Promise<void>;
  openConnectorOAuth(redirectUrl: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  updater?: PlatformAdapter["updater"];
  createClient?(): OrchClient;
  reportError(message: string, kind?: string): Promise<void>;
}

export interface PlatformAdapter {
  readonly isWeb: boolean;
  initApp(): boolean;
  showMainWindow(): Promise<void>;
  getWindowControls(): {
    isMaximized(): Promise<boolean>;
    onResized(cb: () => void): Promise<() => void>;
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
  } | null;

  onEvent<K extends PlatformEventName>(
    name: K,
    handler: (payload: PlatformEvents[K]) => void
  ): Promise<() => void>;

  getAuthUser(): Promise<UserDisplay | null>;
  signInWithGoogle(): Promise<void>;
  signOutAuth(): Promise<void>;

  getBootstrap(): Promise<BootstrapResponse>;
  getBudget(): Promise<BudgetDto>;

  setWorkspace(path: string): Promise<string>;
  createLocalWorkspace(parentDir: string, folderName: string, initGit: boolean): Promise<string>;
  activateCloudProject(project: CloudProjectDto): Promise<void>;
  listCloudProjects(): Promise<CloudProjectDto[]>;
  createCloudProject(name: string, path: string | null, repoUrl: string | null): Promise<CloudProjectDto>;
  deleteCloudProject(projectId: string, workspaceUri: string): Promise<void>;
  deleteLocalWorkspace(workspacePath: string): Promise<void>;
  pickDirectory(): Promise<string | null>;

  listSessionsForWorkspace(
    workspacePath: string,
    limit: number,
    cursor?: string | null
  ): Promise<SessionPageResponse>;
  resetSession(): Promise<SessionPatch>;
  loadSession(sessionId: string, limit: number): Promise<SessionPatch>;
  loadEarlierSession(sessionId: string, limit: number): Promise<SessionPatch>;
  clearSession(sessionId: string): Promise<void>;
  getUserPref(key: string, scoped?: boolean): Promise<string | null>;
  setUserPref(key: string, value: string, scoped?: boolean): Promise<void>;
  startChat(
    sessionId: string,
    model: string,
    prompt: string,
    attachments: PlatformAttachmentInput[],
    thinkingEffort: string,
    onEvent: (patch: SessionPatch) => void
  ): Promise<void>;
  streamCloudSession(sessionId: string, onEvent: (patch: SessionPatch) => void): Promise<void>;
  cancelChat(sessionId: string): Promise<void>;

  listWorkspaceFiles(query: string, limit: number): Promise<FileEntry[]>;
  listWorkspaceDir(path: string): Promise<CloudDirListing>;
  readTextFile(path: string): Promise<CloudFileContent>;
  readBinaryFile(path: string): Promise<ArrayBuffer>;
  localFileUrl(path: string): string | null;
  resolveBlobImageUrl(blobId: string): Promise<string | null>;
  resolveWorkspaceImageUrl(path: string, version: number, epoch: number): Promise<string | null>;
  syncBlobImageUrl(blobId: string): string | null;
  syncWorkspaceImageUrl(path: string, version: number, epoch: number): string | null;
  clearMediaCache(): void;

  pickAttachmentFiles(options: {
    imagesOnly: boolean;
    imageExts: string[];
    docExts: string[];
    supportedExts: string[];
  }): Promise<PlatformAttachmentInput[]>;
  onAttachmentDrop(handler: (items: PlatformAttachmentInput[]) => void): Promise<() => void>;

  startDictation(onEvent: (evt: DictationEvent) => void): Promise<void>;
  stopDictation(): Promise<void>;

  terminalOpen(
    id: string,
    cols: number,
    rows: number,
    onEvent: (evt: TerminalEvent) => void
  ): Promise<void>;
  terminalWrite(id: string, data: string): Promise<void>;
  terminalResize(id: string, cols: number, rows: number): Promise<void>;
  terminalClose(id: string): Promise<void>;

  listConnectors(): Promise<ConnectorDto[]>;
  connectConnector(connectorId: string): Promise<void>;
  disconnectConnector(connectorId: string): Promise<void>;

  openExternal(url: string): Promise<void>;

  updater?: {
    subscribe(listener: (snap: UpdaterStatusSnapshot) => void): () => void;
    getSnapshot(): UpdaterStatusSnapshot;
    start(): Promise<void>;
    apply(): Promise<void>;
  };
  reportError(message: string, kind?: string): Promise<void>;
}
