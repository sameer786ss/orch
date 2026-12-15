import type { DesktopAuthTokens } from "@orch/protocol";
import { contextBridge, ipcRenderer } from "electron";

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

ipcRenderer.on("orch:utility-port", (event) => {
  const port = event.ports[0];
  if (!port) return;
  window.postMessage({ type: "orch:utility-port" }, window.location.origin, [port]);
});

const api = {
  isElectron: true as const,
  platform: process.platform,
  requestUtilityPort: (): void => ipcRenderer.send("orch:request-utility-port"),
  getAuthState: (): Promise<DesktopAuthTokens | null> => ipcRenderer.invoke("auth:get"),
  openSignIn: (): Promise<boolean> => ipcRenderer.invoke("auth:open-signin"),
  refreshAuth: (): Promise<DesktopAuthTokens | null> => ipcRenderer.invoke("auth:refresh"),
  clearAuth: (): Promise<boolean> => ipcRenderer.invoke("auth:clear"),
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke("dialog:pick-directory"),
  openExternal: (url: string): Promise<boolean> =>
    ipcRenderer.invoke("shell:open-external", url),
  startConnectorOAuth: (): Promise<string> =>
    ipcRenderer.invoke("connector:start-loopback"),
  checkForUpdates: (): Promise<UpdaterStatusPayload> => ipcRenderer.invoke("updater:check"),
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke("updater:install"),
  onAuthUpdated: (cb: (tokens: DesktopAuthTokens | null) => void): (() => void) => {
    const handler = (_event: unknown, tokens: DesktopAuthTokens | null) => cb(tokens);
    ipcRenderer.on("orch:auth-updated", handler);
    return () => ipcRenderer.removeListener("orch:auth-updated", handler);
  },
  onAuthError: (cb: (message: string) => void): (() => void) => {
    const handler = (_event: unknown, message: string) => cb(message);
    ipcRenderer.on("orch:auth-error", handler);
    return () => ipcRenderer.removeListener("orch:auth-error", handler);
  },
  onConnectorCallback: (cb: (query: string) => void): (() => void) => {
    const handler = (_event: unknown, query: string) => cb(query);
    ipcRenderer.on("orch:connector-callback", handler);
    return () => ipcRenderer.removeListener("orch:connector-callback", handler);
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
  onOpenThread: (cb: (threadId: string) => void): (() => void) => {
    const handler = (_event: unknown, threadId: string) => cb(threadId);
    ipcRenderer.on("orch:open-thread", handler);
    return () => ipcRenderer.removeListener("orch:open-thread", handler);
  },
};

contextBridge.exposeInMainWorld("orchDesktop", api);
