import type { DesktopAuthTokens } from "@orch/protocol";
import { contextBridge, ipcRenderer } from "electron";
import type {
  OrchDesktopBridge,
  UpdaterStatusPayload,
  WindowStatePayload,
} from "../../../ui/src/vite-env";

export type { UpdaterStatusPayload, WindowStatePayload };

function postOrigin(): string {
  return window.location.origin && window.location.origin !== "null"
    ? window.location.origin
    : "*";
}

ipcRenderer.on("orch:utility-port", (event) => {
  const port = event.ports[0];
  if (!port) return;
  window.postMessage({ type: "orch:utility-port" }, postOrigin(), [port]);
});

ipcRenderer.on("orch:utility-reset", () => {
  window.postMessage({ type: "orch:utility-reset" }, postOrigin());
});

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_event: unknown, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: OrchDesktopBridge = {
  isElectron: true,
  platform: process.platform,
  requestUtilityPort: () => ipcRenderer.send("orch:request-utility-port"),
  getAuthState: () => ipcRenderer.invoke("auth:get") as Promise<DesktopAuthTokens | null>,
  openSignIn: () => ipcRenderer.invoke("auth:open-signin") as Promise<boolean>,
  refreshAuth: () => ipcRenderer.invoke("auth:refresh") as Promise<DesktopAuthTokens | null>,
  clearAuth: () => ipcRenderer.invoke("auth:clear") as Promise<boolean>,
  pickDirectory: () => ipcRenderer.invoke("dialog:pick-directory") as Promise<string | null>,
  openExternal: (url: string) => ipcRenderer.invoke("shell:open-external", url) as Promise<void>,
  startConnectorOAuth: () => ipcRenderer.invoke("connector:start-loopback") as Promise<string>,
  checkForUpdates: () => ipcRenderer.invoke("updater:check") as Promise<UpdaterStatusPayload>,
  installUpdate: () => ipcRenderer.invoke("updater:install") as Promise<boolean>,
  onAuthUpdated: (cb) => subscribe("orch:auth-updated", cb),
  onAuthError: (cb) => subscribe("orch:auth-error", cb),
  onConnectorCallback: (cb) => subscribe("orch:connector-callback", cb),
  onUpdaterStatus: (cb) => subscribe("orch:updater-status", cb),
  onWindowState: (cb) => subscribe("orch:window-state", cb),
  onOpenThread: (cb) => subscribe("orch:open-thread", cb),
};

contextBridge.exposeInMainWorld("orchDesktop", api);
