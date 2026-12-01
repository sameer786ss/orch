import type {
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudProjectDto,
  ConnectorDto,
  DesktopAttachmentInput,
  DictationEvent,
  FileEntry,
  GithubAccountDto,
  GithubReposPageResponse,
  SessionPageResponse,
  SessionPatch,
  TerminalEvent,
  UserDisplay,
  UserEvent,
} from "../generated";

export interface PlatformAttachmentInput extends DesktopAttachmentInput {
  file?: File;
  previewUrl?: string;
}

export interface EmbeddedWebviewHandle {
  setBounds(x: number, y: number, width: number, height: number): Promise<void>;
  navigate(url: string): Promise<void>;
  history(action: "back" | "forward" | "reload" | "stop"): Promise<void>;
  close(): Promise<void>;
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
  "github-changed": { error?: string | null; login?: string | null };
  "file-written": { path?: string };
  "workspace-files-changed": undefined;
}

export type PlatformEventName = keyof PlatformEvents;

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

  // Auth
  getAuthUser(): Promise<UserDisplay | null>;
  signInWithGoogle(): Promise<void>;
  signOutAuth(): Promise<void>;

  // Bootstrap & Budget
  getBootstrap(): Promise<BootstrapResponse>;
  getBudget(): Promise<BudgetDto>;

  // Workspaces & Projects
  setWorkspace(path: string): Promise<string>;
  createLocalWorkspace(parentDir: string, folderName: string, initGit: boolean): Promise<string>;
  activateCloudProject(project: CloudProjectDto): Promise<void>;
  listCloudProjects(): Promise<CloudProjectDto[]>;
  openCloudProject(repoUrl: string): Promise<CloudProjectDto>;
  createCloudProject(name: string, description: string | null, privateRepo: boolean): Promise<CloudProjectDto>;
  deleteCloudProject(projectId: string, workspaceUri: string): Promise<void>;
  deleteLocalWorkspace(workspacePath: string): Promise<void>;
  pickDirectory(): Promise<string | null>;

  // Sessions & Streaming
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

  // Files & Media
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

  // Attachments Picker & Drop
  pickAttachmentFiles(options: {
    imagesOnly: boolean;
    imageExts: string[];
    docExts: string[];
    supportedExts: string[];
  }): Promise<PlatformAttachmentInput[]>;
  onAttachmentDrop(handler: (items: PlatformAttachmentInput[]) => void): Promise<() => void>;

  // Dictation
  startDictation(onEvent: (evt: DictationEvent) => void): Promise<void>;
  stopDictation(): Promise<void>;

  // Terminal
  terminalOpen(
    id: string,
    cols: number,
    rows: number,
    onEvent: (evt: TerminalEvent) => void
  ): Promise<void>;
  terminalWrite(id: string, data: string): Promise<void>;
  terminalResize(id: string, cols: number, rows: number): Promise<void>;
  terminalClose(id: string): Promise<void>;

  // Connectors & GitHub
  listConnectors(): Promise<ConnectorDto[]>;
  getGithubAccount(): Promise<GithubAccountDto | null>;
  connectGithub(): Promise<void>;
  disconnectGithubAccount(): Promise<void>;
  listGithubRepos(query: string, cursor?: string | null): Promise<GithubReposPageResponse>;
  connectConnector(connectorId: string): Promise<void>;
  disconnectConnector(connectorId: string): Promise<void>;

  // External links & Embedded Browser
  openExternal(url: string): Promise<void>;
  createEmbeddedWebview(
    label: string,
    url: string,
    callbacks: { onReady: () => void; onError: (msg: string) => void }
  ): EmbeddedWebviewHandle | null;

  // Updater & Error reporting
  updater?: {
    subscribe(listener: (snap: UpdaterStatusSnapshot) => void): () => void;
    getSnapshot(): UpdaterStatusSnapshot;
    start(): Promise<void>;
    apply(): Promise<void>;
  };
  reportError(message: string, kind?: string): Promise<void>;
}
