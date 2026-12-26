import { create } from 'zustand';
import { getApiBaseUrl, orchApi } from './apiClient';
import { useAuthStore } from './authStore';

export type TerminalConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'exited'
  | 'error';

const MAX_BUFFER_CHARS = 32_000;
const CONNECT_TIMEOUT_MS = 12_000;

let terminalWs: WebSocket | null = null;
let activeTerminalWorkspace: string | null = null;
let connectSeq = 0;
let connectTimeout: ReturnType<typeof setTimeout> | null = null;
let bufferChunks: string[] = [];
let bufferTotalLen = 0;
const terminalListeners = new Set<(text: string) => void>();

function appendBufferChunk(chunk: string): string {
  if (!chunk) return bufferChunks.join('');
  bufferChunks.push(chunk);
  bufferTotalLen += chunk.length;
  while (bufferChunks.length > 1 && bufferTotalLen > MAX_BUFFER_CHARS) {
    const removed = bufferChunks.shift()!;
    bufferTotalLen -= removed.length;
  }
  return bufferChunks.join('');
}

function clearSocketTimer(): void {
  if (connectTimeout) {
    clearTimeout(connectTimeout);
    connectTimeout = null;
  }
}

export interface TerminalState {
  status: TerminalConnectionStatus;
  error: string | null;
  buffer: string;
  connect(workspaceUri: string, cols: number, rows: number, force?: boolean): Promise<void>;
  sendInput(text: string): void;
  resize(cols: number, rows: number): void;
  clearBuffer(): void;
  disconnect(): void;
  disconnectIfWorkspace(workspaceUri: string): void;
  addListener(cb: (chunk: string) => void): () => void;
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  status: 'idle',
  error: null,
  buffer: '',

  async connect(workspaceUri, cols, rows, force = false) {
    if (
      !force &&
      terminalWs &&
      activeTerminalWorkspace === workspaceUri &&
      (terminalWs.readyState === WebSocket.OPEN ||
        terminalWs.readyState === WebSocket.CONNECTING)
    ) {
      if (terminalWs.readyState === WebSocket.OPEN) {
        get().resize(cols, rows);
      }
      return;
    }

    get().disconnect();
    const seq = ++connectSeq;
    activeTerminalWorkspace = workspaceUri;
    set({ status: 'connecting', error: null, buffer: '' });

    const openSocket = async (forceRefreshToken: boolean, warmFirst: boolean) => {
      if (connectSeq !== seq || activeTerminalWorkspace !== workspaceUri) return;

      if (warmFirst) {
        try {
          await orchApi.warmWorkspace(workspaceUri);
        } catch {
          // Proceed to WS attempt so server/WS reports exact failure if unavailable
        }
      }

      const token = await useAuthStore.getState().getFreshToken(forceRefreshToken);
      if (connectSeq !== seq || activeTerminalWorkspace !== workspaceUri) return;
      if (!token) {
        set({
          status: 'error',
          error: 'Authentication token unavailable. Sign in again.',
        });
        return;
      }

      const httpBase = getApiBaseUrl()
        .replace(/^https:/, 'wss:')
        .replace(/^http:/, 'ws:');
      const url = `${httpBase}/v1/terminal/ws?workspaceUri=${encodeURIComponent(workspaceUri)}&cols=${cols}&rows=${rows}`;

      const WS = WebSocket as unknown as {
        new (
          u: string,
          protocols?: string | string[] | null,
          options?: { headers?: Record<string, string> },
        ): WebSocket;
      };
      const ws = new WS(url, [], {
        headers: { Authorization: `Bearer ${token}` },
      });
      ws.binaryType = 'arraybuffer';
      terminalWs = ws;

      const decoder = new TextDecoder();
      let opened = false;
      let retried = forceRefreshToken;

      clearSocketTimer();
      connectTimeout = setTimeout(() => {
        if (connectSeq !== seq || terminalWs !== ws || opened) return;
        try {
          ws.close();
        } catch {}
        terminalWs = null;
        if (!retried) {
          retried = true;
          void openSocket(true, true);
          return;
        }
        set({
          status: 'error',
          error: 'Terminal connection timed out',
        });
      }, CONNECT_TIMEOUT_MS);

      ws.onopen = () => {
        clearSocketTimer();
        if (connectSeq !== seq || terminalWs !== ws) {
          try {
            ws.close();
          } catch {}
          return;
        }
        opened = true;
        set({ status: 'connected', error: null });
      };

      ws.onmessage = (event) => {
        if (terminalWs !== ws) return;
        if (typeof event.data === 'string') {
          let handledControl = false;
          try {
            const frame = JSON.parse(event.data) as {
              type?: string;
              message?: string;
            };
            if (frame && typeof frame === 'object' && !Array.isArray(frame)) {
              if (frame.type === 'exit') {
                handledControl = true;
                set({ status: 'exited' });
              } else if (frame.type === 'error') {
                handledControl = true;
                set({
                  status: 'error',
                  error: frame.message || 'Terminal error',
                });
              }
            }
          } catch {
            handledControl = false;
          }
          if (!handledControl) {
            const nextBuffer = appendBufferChunk(event.data);
            set({ buffer: nextBuffer });
            for (const cb of terminalListeners) cb(event.data);
          }
        } else if (event.data instanceof ArrayBuffer) {
          const text = decoder.decode(new Uint8Array(event.data), { stream: true });
          if (text) {
            const nextBuffer = appendBufferChunk(text);
            set({ buffer: nextBuffer });
            for (const cb of terminalListeners) cb(text);
          }
        }
      };

      ws.onerror = (ev) => {
        clearSocketTimer();
        if (connectSeq !== seq || terminalWs !== ws) return;
        const rawMsg = (ev as unknown as { message?: unknown })?.message;
        const msg =
          typeof rawMsg === 'string' && rawMsg.trim()
            ? rawMsg.trim()
            : 'Terminal WebSocket connection failed';

        if (!opened && !retried) {
          retried = true;
          try {
            ws.close();
          } catch {}
          terminalWs = null;
          void openSocket(true, true);
          return;
        }
        set({
          status: 'error',
          error: msg,
        });
      };

      ws.onclose = (ev) => {
        clearSocketTimer();
        if (connectSeq !== seq || terminalWs !== ws) return;
        terminalWs = null;
        if (!opened && !retried) {
          retried = true;
          void openSocket(true, true);
          return;
        }
        const curStatus = get().status;
        if (curStatus === 'connecting') {
          const detail = ev?.reason?.trim()
            ? `${ev.reason.trim()} (${ev.code})`
            : `Terminal disconnected (${ev?.code ?? 'closed'})`;
          set({ status: 'error', error: detail });
        } else if (curStatus === 'connected') {
          set({ status: 'exited' });
        }
      };
    };

    await openSocket(false, false);
  },

  sendInput(text) {
    if (!terminalWs || terminalWs.readyState !== WebSocket.OPEN) return;
    const bytes = new TextEncoder().encode(text);
    terminalWs.send(bytes);
  },

  resize(cols, rows) {
    if (!terminalWs || terminalWs.readyState !== WebSocket.OPEN) return;
    terminalWs.send(JSON.stringify({ type: 'resize', cols, rows }));
  },

  clearBuffer() {
    bufferChunks = [];
    bufferTotalLen = 0;
    set({ buffer: '' });
  },

  disconnect() {
    connectSeq += 1;
    clearSocketTimer();
    activeTerminalWorkspace = null;
    if (terminalWs) {
      const ws = terminalWs;
      terminalWs = null;
      try {
        ws.close();
      } catch {
        // Ignore
      }
    }
    bufferChunks = [];
    bufferTotalLen = 0;
    set({ status: 'idle', error: null, buffer: '' });
  },

  disconnectIfWorkspace(workspaceUri) {
    if (activeTerminalWorkspace === workspaceUri) {
      get().disconnect();
    }
  },

  addListener(cb) {
    terminalListeners.add(cb);
    return () => {
      terminalListeners.delete(cb);
    };
  },
}));
