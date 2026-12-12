import type { DesktopAuthTokens } from "@orch/protocol";
import { contextBridge, ipcRenderer } from "electron";

export interface UpdaterStatusPayload {
  status: string;
  version?: string;
  percent?: number;
  error?: string;
}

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

const api = {
  isElectron: true as const,
  platform: process.platform,
  getLocalServerConfig: (): Promise<LocalServerConfig> =>
    ipcRenderer.invoke("orch:local-server-config"),
  getAuthState: (): Promise<DesktopAuthTokens | null> => ipcRenderer.invoke("auth:get"),
  openSignIn: (): Promise<boolean> => ipcRenderer.invoke("auth:open-signin"),
  refreshAuth: (): Promise<DesktopAuthTokens | null> => ipcRenderer.invoke("auth:refresh"),
  clearAuth: (): Promise<boolean> => ipcRenderer.invoke("auth:clear"),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke("dialog:pick-directory"),
  resolveLocalDirectory: (rawPath: string): Promise<ResolvedLocalDirectory> =>
    ipcRenderer.invoke("dialog:resolve-directory", rawPath),
  openExternal: (url: string): Promise<boolean> =>
    ipcRenderer.invoke("shell:open-external", url),
  checkForUpdates: (): Promise<UpdaterStatusPayload> => ipcRenderer.invoke("updater:check"),
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke("updater:install"),
  onAuthUpdated: (cb: (tokens: DesktopAuthTokens | null) => void): (() => void) => {
    const handler = (_event: unknown, tokens: DesktopAuthTokens | null) => cb(tokens);
    ipcRenderer.on("orch:auth-updated", handler);
    return () => ipcRenderer.removeListener("orch:auth-updated", handler);
  },
  onDeepLink: (cb: (payload: { url: string; error?: string }) => void): (() => void) => {
    const handler = (_event: unknown, payload: { url: string; error?: string }) =>
      cb(payload);
    ipcRenderer.on("orch:deep-link", handler);
    return () => ipcRenderer.removeListener("orch:deep-link", handler);
  },
  onUpdaterStatus: (cb: (payload: UpdaterStatusPayload) => void): (() => void) => {
    const handler = (_event: unknown, payload: UpdaterStatusPayload) => cb(payload);
    ipcRenderer.on("orch:updater-status", handler);
    return () => ipcRenderer.removeListener("orch:updater-status", handler);
  },
  onWindowState: (cb: (payload: WindowStatePayload) => void): (() => void) => {
    const handler = (_event: unknown, payload: WindowStatePayload) => cb(payload);
    ipcRenderer.on("orch:window-state", handler);
    return () => ipcRenderer.removeListener("orch:window-state", handler);
  },
};

contextBridge.exposeInMainWorld("orchDesktop", api);
