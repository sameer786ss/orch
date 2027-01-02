import type { TerminalClientFrameDto, TerminalServerFrameDto } from "@orch/api-client";
import type { TerminalEvent } from "./types";

const UTF8_ENCODER = new TextEncoder();

export interface TerminalConnectionOptions {
  baseUrl: string;
  workspaceUri: string;
  cols: number;
  rows: number;
  token?: string;
  ticket?: string;
}

export function createWebSocketTerminalTransport() {
  const active = new Map<string, WebSocket>();

  return {
    async open(
      termId: string,
      opts: TerminalConnectionOptions,
      onEvent: (ev: TerminalEvent) => void,
    ): Promise<void> {
      const wsBase = opts.baseUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
      const url = new URL(`${wsBase}/v1/terminal/ws`);
      if (opts.token) {
        url.searchParams.set("token", opts.token);
      }
      if (opts.ticket) {
        url.searchParams.set("ticket", opts.ticket);
      }
      url.searchParams.set("workspaceUri", opts.workspaceUri);
      url.searchParams.set("cols", String(opts.cols));
      url.searchParams.set("rows", String(opts.rows));

      const ws = new WebSocket(url.toString());
      ws.binaryType = "arraybuffer";
      active.set(termId, ws);

      const decoder = new TextDecoder("utf-8", { fatal: false });
      let opened = false;
      let exited = false;

      await new Promise<void>((resolve, reject) => {
        const settleReject = (message: string) => {
          if (active.get(termId) === ws) {
            active.delete(termId);
          }
          reject(new Error(message));
        };

        ws.onopen = () => {
          opened = true;
          resolve();
        };
        ws.onerror = () => {
          if (!opened) {
            settleReject("Terminal WebSocket connection failed");
          } else {
            onEvent({ type: "error", message: "Terminal WebSocket error" });
          }
        };
        ws.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const text = decoder.decode(ev.data, { stream: true });
            if (text) onEvent({ type: "data", data: text });
          } else if (typeof ev.data === "string") {
            try {
              const frame = JSON.parse(ev.data) as TerminalServerFrameDto;
              if (frame.type === "exit") {
                exited = true;
                const trailing = decoder.decode();
                if (trailing) onEvent({ type: "data", data: trailing });
                onEvent({ type: "exit", code: frame.code });
              } else if (frame.type === "error") {
                onEvent({ type: "error", message: frame.message });
              }
            } catch {
              onEvent({ type: "data", data: ev.data });
            }
          }
        };
        ws.onclose = () => {
          if (active.get(termId) === ws) {
            active.delete(termId);
          }
          if (!opened) {
            settleReject("Terminal WebSocket closed before connecting");
            return;
          }
          const trailing = decoder.decode();
          if (trailing) onEvent({ type: "data", data: trailing });
          if (!exited) {
            exited = true;
            onEvent({ type: "exit", code: null });
          }
        };
      });
    },

    write(termId: string, data: string): void {
      const ws = active.get(termId);
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(UTF8_ENCODER.encode(data));
      }
    },

    resize(termId: string, cols: number, rows: number): void {
      const ws = active.get(termId);
      if (ws?.readyState === WebSocket.OPEN) {
        const frame: TerminalClientFrameDto = { type: "resize", cols, rows };
        ws.send(JSON.stringify(frame));
      }
    },

    close(termId: string): void {
      const ws = active.get(termId);
      if (!ws) return;
      active.delete(termId);
      ws.close();
    },
  };
}
