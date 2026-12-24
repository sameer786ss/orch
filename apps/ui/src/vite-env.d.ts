/// <reference types="vite/client" />
import type { DesktopAuthTokens } from "@orch/api-client";

export interface TauriUpdaterPayload {
  status: string;
  version?: string;
  percent?: number;
  error?: string;
}

export interface TauriWindowStatePayload {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

export type DesktopAuthSnapshot = DesktopAuthTokens;

declare global {
  const __ORCH_IS_WEB__: boolean;
  const __ORCH_APP_VERSION__: string;

  interface ImportMetaEnv {
    readonly SENTRY_DSN?: string;
  }
}
