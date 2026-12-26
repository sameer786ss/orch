import { create } from 'zustand';
import { getApiBaseUrl } from './apiClient';
import { useAuthStore } from './authStore';

export type TerminalConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'exited'
  | 'error';

let terminalWs: WebSocket | null = null;
let activeTerminalWorkspace: string | null = null;
const terminalListeners = new Set<(text: string) => void>();

export interface TerminalState {
  status: TerminalConnectionStatus;
  error: string | null;
  buffer: string;
  connect(workspaceUri: string, cols: number, rows: number, force?: boolean): Promise<void>;
  sendInput(text: string): void;
  resize(cols: number, rows: number): void;
  clearBuffer(): void;
  disconnect(): void;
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
      return;
    }

    get().disconnect();
    activeTerminalWorkspace = workspaceUri;
    set({ status: 'connecting', error: null, buffer: '' });

    const token = await useAuthStore.getState().getFreshToken(false);
    if (activeTerminalWorkspace !== workspaceUri) return;

    const httpBase = getApiBaseUrl()
      .replace(/^https:/, 'wss:')
      .replace(/^http:/, 'ws:');
    const url = `${httpBase}/v1/terminal/ws?workspaceUri=${encodeURIComponent(workspaceUri)}&cols=${cols}&rows=${rows}`;

    const WS = WebSocket as unknown as {
      new (
        u: string,
        protocols?: string | string[],
        options?: { headers?: Record<string, string> },
      ): WebSocket;
    };
    const ws = new WS(
      url,
      undefined,
      token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    );
    ws.binaryType = 'arraybuffer';
    terminalWs = ws;

    const decoder = new TextDecoder();

    ws.onopen = () => {
      if (terminalWs === ws) {
        set({ status: 'connected', error: null });
      }
    };

    ws.onmessage = (event) => {
      if (terminalWs !== ws) return;
      if (typeof event.data === 'string') {
        try {
          const frame = JSON.parse(event.data) as {
            type?: string;
            message?: string;
            code?: number;
          };
          if (frame.type === 'exit') {
            set({ status: 'exited' });
          } else if (frame.type === 'error') {
            set({
              status: 'error',
              error: frame.message || 'Terminal error',
            });
          }
        } catch {
          set((s) => ({
            buffer: (s.buffer + event.data).slice(-24_000),
          }));
          for (const cb of terminalListeners) cb(event.data);
        }
      } else if (event.data instanceof ArrayBuffer) {
        const text = decoder.decode(new Uint8Array(event.data), { stream: true });
        if (text) {
          set((s) => ({
            buffer: (s.buffer + text).slice(-24_000),
          }));
          for (const cb of terminalListeners) cb(text);
        }
      }
    };

    ws.onerror = () => {
      if (terminalWs === ws) {
        set({
          status: 'error',
          error: 'Terminal WebSocket connection failed',
        });
      }
    };

    ws.onclose = () => {
      if (terminalWs === ws) {
        terminalWs = null;
        if (get().status === 'connected' || get().status === 'connecting') {
          set({ status: 'exited' });
        }
      }
    };
  },

  sendInput(text) {
    if (!terminalWs || terminalWs.readyState !== WebSocket.OPEN) return;
    const bytes = new TextEncoder().encode(text);
    terminalWs.send(bytes.buffer);
  },

  resize(cols, rows) {
    if (!terminalWs || terminalWs.readyState !== WebSocket.OPEN) return;
    terminalWs.send(JSON.stringify({ type: 'resize', cols, rows }));
  },

  clearBuffer() {
    set({ buffer: '' });
  },

  disconnect() {
    activeTerminalWorkspace = null;
    if (terminalWs) {
      try {
        terminalWs.close();
      } catch {
        // Ignore
      }
      terminalWs = null;
    }
    set({ status: 'idle', error: null, buffer: '' });
  },

  addListener(cb) {
    terminalListeners.add(cb);
    return () => {
      terminalListeners.delete(cb);
    };
  },
}));
