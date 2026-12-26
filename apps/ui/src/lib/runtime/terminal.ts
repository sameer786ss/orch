import { openTerminalWebSocket, type TerminalSocketHandle } from "@orch/api-client";
import type { TerminalEvent } from "./types";

export interface TerminalConnectionOptions {
  baseUrl: string;
  workspaceUri: string;
  cols: number;
  rows: number;
  token?: string;
}

export function createWebSocketTerminalTransport() {
  const active = new Map<string, TerminalSocketHandle>();

  return {
    async open(
      termId: string,
      opts: TerminalConnectionOptions,
      onEvent: (ev: TerminalEvent) => void,
    ): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const handle = openTerminalWebSocket({
          baseUrl: opts.baseUrl,
          workspaceUri: opts.workspaceUri,
          cols: opts.cols,
          rows: opts.rows,
          token: opts.token,
          authInQuery: true,
          onOpen: () => {
            settled = true;
            resolve();
          },
          onData: (data) => {
            onEvent({ type: "data", data });
          },
          onExit: (code) => {
            onEvent({ type: "exit", code });
          },
          onError: (message, opened) => {
            if (!opened && !settled) {
              settled = true;
              if (active.get(termId) === handle) active.delete(termId);
              reject(new Error(message));
            } else {
              onEvent({ type: "error", message: "Terminal WebSocket error" });
            }
          },
          onClose: ({ opened, exited }) => {
            if (active.get(termId) === handle) {
              active.delete(termId);
            }
            if (!opened && !settled) {
              settled = true;
              reject(new Error("Terminal WebSocket closed before connecting"));
              return;
            }
            if (!exited) {
              onEvent({ type: "exit", code: null });
            }
          },
        });
        active.set(termId, handle);
      });
    },

    write(termId: string, data: string): void {
      active.get(termId)?.write(data);
    },

    resize(termId: string, cols: number, rows: number): void {
      active.get(termId)?.resize(cols, rows);
    },

    close(termId: string): void {
      const handle = active.get(termId);
      if (!handle) return;
      active.delete(termId);
      handle.close();
    },
  };
}
