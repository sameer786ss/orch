import type { TerminalClientFrameDto, TerminalServerFrameDto } from "@orch/api-client";
import { create } from "zustand";
import { getValidFirebaseToken } from "../api/client";
import { registerAuthResetHandler } from "../auth/authReset";
import { ENV } from "../config/env";
import { captureSentryError, captureSentryMessage } from "../telemetry/sentry";
import { normalizeWorkspaceUri } from "./workspaceStore";

export type TerminalStatus = "disconnected" | "connecting" | "connected" | "exited";

type TerminalWebSocketConstructor = new (
  url: string,
  protocols?: string | string[],
  options?: { headers?: Record<string, string> },
) => WebSocket;

interface TerminalState {
  workspace: string;
  status: TerminalStatus;
  error: string | null;
  ctrlActive: boolean;
  altActive: boolean;
  outputSeq: number;
}

interface TerminalActions {
  connect: (workspaceUri: string, cols: number, rows: number) => Promise<void>;
  sendInput: (seq: string) => void;
  resize: (cols: number, rows: number) => void;
  toggleCtrl: () => void;
  toggleAlt: () => void;
  disconnect: () => void;
  reset: () => void;
}

let activeWs: WebSocket | null = null;
let connectionGen = 0;
let lastCols = 0;
let lastRows = 0;
const outputListeners = new Set<(base64Chunk: string) => void>();
const encoder = new TextEncoder();

export function subscribeTerminalOutput(cb: (base64Chunk: string) => void): () => void {
  outputListeners.add(cb);
  return () => {
    outputListeners.delete(cb);
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function applyModifiers(seq: string, ctrl: boolean, alt: boolean): string {
  let out = seq;
  if (ctrl && out.length === 1) {
    const ch = out[0]!.toUpperCase();
    const code = ch.charCodeAt(0);
    if ((code >= 64 && code <= 95) || ch === " ") {
      out = String.fromCharCode(code & 0x1f);
    }
  }
  if (alt && out.length > 0 && !out.startsWith("\x1b")) {
    out = `\x1b${out}`;
  }
  return out;
}

function closeActiveSocket(): void {
  if (!activeWs) return;
  const ws = activeWs;
  activeWs = null;
  try {
    ws.close(1000, "Closed");
  } catch {
    // Socket already closing
  }
}

export const useTerminalStore = create<TerminalState & TerminalActions>((set, get) => ({
  workspace: "",
  status: "disconnected",
  error: null,
  ctrlActive: false,
  altActive: false,
  outputSeq: 0,

  connect: async (workspaceUri, cols, rows) => {
    const clampedCols = Math.max(20, Math.min(240, Math.round(cols)));
    const clampedRows = Math.max(8, Math.min(120, Math.round(rows)));
    const normWorkspace = normalizeWorkspaceUri(workspaceUri);
    const gen = ++connectionGen;

    closeActiveSocket();
    lastCols = clampedCols;
    lastRows = clampedRows;

    set({
      workspace: normWorkspace,
      status: "connecting",
      error: null,
      ctrlActive: false,
      altActive: false,
    });

    try {
      const token = await getValidFirebaseToken(false);
      if (gen !== connectionGen) return;

      const wsBase = ENV.cloudApiUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
      const url = new URL(`${wsBase}/v1/terminal/ws`);
      url.searchParams.set("workspaceUri", normWorkspace);
      url.searchParams.set("cols", String(clampedCols));
      url.searchParams.set("rows", String(clampedRows));

      const WS = WebSocket as unknown as TerminalWebSocketConstructor;
      const ws = new WS(url.toString(), undefined, {
        headers: { Authorization: `Bearer ${token}` },
      });
      ws.binaryType = "arraybuffer";
      activeWs = ws;

      ws.onopen = () => {
        if (gen !== connectionGen) {
          ws.close(1000, "Superseded");
          return;
        }
        set({ status: "connected", error: null });
      };

      ws.onmessage = (event) => {
        if (gen !== connectionGen) return;
        if (event.data instanceof ArrayBuffer) {
          const b64 = bytesToBase64(new Uint8Array(event.data));
          for (const listener of outputListeners) {
            listener(b64);
          }
          set((s) => ({ outputSeq: s.outputSeq + 1 }));
          return;
        }
        if (typeof event.data === "string") {
          try {
            const ctrl = JSON.parse(event.data) as TerminalServerFrameDto;
            if (ctrl.type === "exit") {
              set({ status: "exited" });
              ws.close(1000, "Exited");
            } else if (ctrl.type === "error") {
              captureSentryMessage(ctrl.message, {
                area: "terminal",
                action: "server_error",
                extra: { workspace: normWorkspace },
              });
              set({ error: ctrl.message });
            }
          } catch (err) {
            captureSentryError(err, { area: "terminal", action: "ws_decode" });
          }
        }
      };

      ws.onerror = () => {
        if (gen !== connectionGen) return;
        set({ error: "Terminal connection error", status: "exited" });
      };

      ws.onclose = () => {
        if (gen !== connectionGen) return;
        if (activeWs === ws) activeWs = null;
        set((s) => ({
          status: s.status === "exited" ? "exited" : "disconnected",
        }));
      };
    } catch (err) {
      if (gen !== connectionGen) return;
      captureSentryError(err, { area: "terminal", action: "connect" });
      set({
        status: "exited",
        error: err instanceof Error ? err.message : "Failed to connect terminal",
      });
    }
  },

  sendInput: (seq) => {
    const ws = activeWs;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const { ctrlActive, altActive } = get();
    const transformed = applyModifiers(seq, ctrlActive, altActive);
    if (ctrlActive || altActive) {
      set({ ctrlActive: false, altActive: false });
    }
    const bytes = encoder.encode(transformed);
    ws.send(bytes.buffer);
  },

  resize: (cols, rows) => {
    const ws = activeWs;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const clampedCols = Math.max(20, Math.min(240, Math.round(cols)));
    const clampedRows = Math.max(8, Math.min(120, Math.round(rows)));
    if (clampedCols === lastCols && clampedRows === lastRows) return;
    lastCols = clampedCols;
    lastRows = clampedRows;
    const frame: TerminalClientFrameDto = {
      type: "resize",
      cols: clampedCols,
      rows: clampedRows,
    };
    ws.send(JSON.stringify(frame));
  },

  toggleCtrl: () => set((s) => ({ ctrlActive: !s.ctrlActive })),

  toggleAlt: () => set((s) => ({ altActive: !s.altActive })),

  disconnect: () => {
    connectionGen += 1;
    closeActiveSocket();
    lastCols = 0;
    lastRows = 0;
    set({ status: "disconnected", ctrlActive: false, altActive: false });
  },

  reset: () => {
    connectionGen += 1;
    closeActiveSocket();
    lastCols = 0;
    lastRows = 0;
    set({
      workspace: "",
      status: "disconnected",
      error: null,
      ctrlActive: false,
      altActive: false,
      outputSeq: 0,
    });
  },
}));

registerAuthResetHandler(() => useTerminalStore.getState().reset());
