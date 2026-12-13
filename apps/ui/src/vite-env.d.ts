/// <reference types="vite/client" />
import type { DesktopAuthTokens } from "@orch/protocol";

export interface LocalServerConfig {
  baseUrl: string;
  token: string;
}

export interface ResolvedLocalDirectory {
  path: string;
  exists: boolean;
  isDir: boolean;
}

export interface WindowStatePayload {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

export interface OrchDesktopBridge {
  isElectron: true;
  platform: string;
  getLocalServerConfig: () => Promise<LocalServerConfig>;
  getAuthState: () => Promise<DesktopAuthTokens | null>;
  openSignIn: () => Promise<boolean>;
  refreshAuth: () => Promise<DesktopAuthTokens | null>;
  clearAuth: () => Promise<boolean>;
  pickDirectory: () => Promise<string | null>;
  resolveLocalDirectory: (rawPath: string) => Promise<ResolvedLocalDirectory>;
  openExternal: (url: string) => Promise<boolean>;
  checkForUpdates: () => Promise<{ status: string; version?: string; percent?: number; error?: string }>;
  installUpdate: () => Promise<boolean>;
  onAuthUpdated: (cb: (tokens: DesktopAuthTokens | null) => void) => () => void;
  onDeepLink: (cb: (payload: { url: string; error?: string }) => void) => () => void;
  onUpdaterStatus: (cb: (payload: { status: string; version?: string; percent?: number; error?: string }) => void) => () => void;
  onWindowState: (cb: (payload: WindowStatePayload) => void) => () => void;
}

declare global {
  const __ORCH_IS_WEB__: boolean;
  const __ORCH_APP_VERSION__: string;

  interface ImportMetaEnv {
    readonly VITE_CLOUD_API_URL?: string;
    readonly VITE_WEB_APP_URL?: string;
    readonly SENTRY_DSN?: string;
  }

  interface Window {
    orchDesktop?: OrchDesktopBridge;
  }
}
