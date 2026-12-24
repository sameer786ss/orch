/// <reference types="vite/client" />
import type { DesktopAuthTokens } from "@orch/api-client";

export interface TauriEvent<T> {
  event: string;
  id: number;
  payload: T;
}

export interface TauriGlobalApi {
  core: {
    invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event: {
    listen: <T = unknown>(
      event: string,
      handler: (event: TauriEvent<T>) => void,
    ) => Promise<() => void>;
  };
  window: {
    getCurrentWindow: () => {
      minimize: () => Promise<void>;
      toggleMaximize: () => Promise<void>;
      close: () => Promise<void>;
    };
  };
}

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

  interface Window {
    __TAURI__?: TauriGlobalApi;
  }
}
