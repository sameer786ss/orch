import type { AuthUserDto, OrchFetchClient } from "@orch/api-client";
import type { TerminalEvent } from "../media";

export type RuntimeAppView = "chat" | "integrations";

export interface UpdaterStatusSnapshot {
  status:
    | "idle"
    | "checking"
    | "available"
    | "downloading"
    | "installing"
    | "readyToRestart"
    | "manualUpdate"
    | "failed"
    | "up-to-date";
  version: string;
  percent: number;
  error: string | null;
}

export interface AuthRuntimeCallbacks {
  onAuthenticated: (user: AuthUserDto) => Promise<void>;
  onSignedOut: (error?: string | null) => void;
  onSessionRevoked: () => void;
  onAuthError: (message: string) => void;
  onSignInCancelled: () => void;
}

export interface AuthRuntime {
  initialize: (callbacks: AuthRuntimeCallbacks) => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  getAccessToken: () => Promise<string | null>;
  clearCachedSession: () => void;
}

export interface UpdaterRuntime {
  getSnapshot: () => UpdaterStatusSnapshot;
  subscribe: (cb: (snap: UpdaterStatusSnapshot) => void) => () => void;
  start: () => Promise<void>;
  apply: () => Promise<void>;
}

export interface AppRuntime {
  readonly kind: "web" | "desktop";
  readonly target: "local" | "cloud";
  readonly isMac: boolean;
  readonly isWin: boolean;
  readonly supportsUpdater: boolean;
  readonly showTrafficSpacer: boolean;
  readonly showWindowBrand: boolean;
  readonly defaultScratchPath: string;
  readonly signInSubtitle: string;
  readonly sentryRelease: string;
  readonly sentryPlatform: "web" | "desktop";
  readonly sentryRuntime: "browser" | "electron-renderer";
  initWindowChrome: () => void;
  openExternal: (url: string) => Promise<void>;
  prepareConnectorCallbackUrl: () => Promise<string>;
  openConnectorRedirect: (url: string) => Promise<void>;
  pickDirectory: () => Promise<string | null>;
  onConnectorCallback: (cb: (params: URLSearchParams) => void) => () => void;
  onOpenThread: (cb: (threadId: string) => void) => () => void;
  getActiveToken: () => Promise<string | null>;
  readonly apiBaseUrl: string;
  readonly fetch: typeof globalThis.fetch;
  readonly api: OrchFetchClient;
  openTerminal: (
    termId: string,
    workspaceUri: string,
    cols: number,
    rows: number,
    onEvent: (ev: TerminalEvent) => void,
  ) => Promise<void>;
  terminalWrite: (termId: string, data: string) => Promise<void>;
  terminalResize: (termId: string, cols: number, rows: number) => Promise<void>;
  terminalClose: (termId: string) => Promise<void>;
  navigation: {
    initialView: () => RuntimeAppView;
    syncViewPath: (view: RuntimeAppView) => void;
    consumeConnectorOAuthParams: () => URLSearchParams | null;
  };
  auth: AuthRuntime;
  updater?: UpdaterRuntime;
}
