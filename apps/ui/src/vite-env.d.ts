/// <reference types="vite/client" />
import type { DesktopAuthTokens } from "@orch/protocol";

export interface UpdaterStatusPayload {
  status: string;
  version?: string;
  percent?: number;
  error?: string;
}

export interface WindowStatePayload {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

export interface OrchDesktopBridge {
  isElectron: true;
  platform: string;
  requestUtilityPort: () => void;
  getAuthState: () => Promise<DesktopAuthTokens | null>;
  openSignIn: () => Promise<boolean>;
  refreshAuth: () => Promise<DesktopAuthTokens | null>;
  clearAuth: () => Promise<boolean>;
  pickDirectory: () => Promise<string | null>;
  openExternal: (url: string) => Promise<void>;
  startConnectorOAuth: () => Promise<string>;
  checkForUpdates: () => Promise<UpdaterStatusPayload>;
  installUpdate: () => Promise<boolean>;
  onAuthUpdated: (cb: (tokens: DesktopAuthTokens | null) => void) => () => void;
  onAuthError: (cb: (message: string) => void) => () => void;
  onConnectorCallback: (cb: (query: string) => void) => () => void;
  onUpdaterStatus: (cb: (payload: UpdaterStatusPayload) => void) => () => void;
  onWindowState: (cb: (payload: WindowStatePayload) => void) => () => void;
  onOpenThread: (cb: (threadId: string) => void) => () => void;
}

declare global {
  const __ORCH_IS_WEB__: boolean;
  const __ORCH_APP_VERSION__: string;

  interface ImportMetaEnv {
    readonly SENTRY_DSN?: string;
  }

  interface Window {
    orchDesktop?: OrchDesktopBridge;
  }
}
