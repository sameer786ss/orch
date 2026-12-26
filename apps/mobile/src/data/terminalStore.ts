import { create } from 'zustand';
import { openTerminalWebSocket, type TerminalSocketHandle } from '@orch/api-client';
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

let terminalHandle: TerminalSocketHandle | null = null;
let activeTerminalWorkspace: string | null = null;
let connectSeq = 0;
let bufferChunks: string[] = [];
let bufferTotalLen = 0;
const terminalListeners = new Set<(text: string) => void>();

function appendBufferChunk(chunk: string): void {
  if (!chunk) return;
  bufferChunks.push(chunk);
  bufferTotalLen += chunk.length;
  while (bufferChunks.length > 1 && bufferTotalLen > MAX_BUFFER_CHARS) {
    const removed = bufferChunks.shift()!;
    bufferTotalLen -= removed.length;
  }
}

export interface TerminalState {
  status: TerminalConnectionStatus;
  error: string | null;
  getBufferedOutput(): string;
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

  getBufferedOutput() {
    return bufferChunks.join('');
  },

  async connect(workspaceUri, cols, rows, force = false) {
    if (
      !force &&
      terminalHandle?.isActive() &&
      activeTerminalWorkspace === workspaceUri
    ) {
      terminalHandle.resize(cols, rows);
      return;
    }

    get().disconnect();
    const seq = ++connectSeq;
    activeTerminalWorkspace = workspaceUri;
    set({ status: 'connecting', error: null });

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

      let retried = forceRefreshToken;
      const handle = openTerminalWebSocket({
        baseUrl: getApiBaseUrl(),
        workspaceUri,
        cols,
        rows,
        token,
        authInQuery: false,
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        onOpen: () => {
          if (connectSeq !== seq || terminalHandle !== handle) {
            handle.close();
            return;
          }
          set({ status: 'connected', error: null });
        },
        onData: (text) => {
          if (terminalHandle !== handle) return;
          appendBufferChunk(text);
          for (const cb of terminalListeners) cb(text);
        },
        onExit: () => {
          if (terminalHandle !== handle) return;
          set({ status: 'exited' });
        },
        onError: (message, opened) => {
          if (connectSeq !== seq || terminalHandle !== handle) return;
          if (!opened && !retried) {
            retried = true;
            handle.close();
            terminalHandle = null;
            void openSocket(true, true);
            return;
          }
          set({ status: 'error', error: message });
        },
        onClose: ({ opened, code, reason }) => {
          if (connectSeq !== seq || terminalHandle !== handle) return;
          terminalHandle = null;
          if (!opened && !retried) {
            retried = true;
            void openSocket(true, true);
            return;
          }
          const curStatus = get().status;
          if (curStatus === 'connecting') {
            const detail = reason?.trim()
              ? `${reason.trim()} (${code})`
              : `Terminal disconnected (${code ?? 'closed'})`;
            set({ status: 'error', error: detail });
          } else if (curStatus === 'connected') {
            set({ status: 'exited' });
          }
        },
      });
      terminalHandle = handle;
    };

    await openSocket(false, false);
  },

  sendInput(text) {
    terminalHandle?.write(text);
  },

  resize(cols, rows) {
    terminalHandle?.resize(cols, rows);
  },

  clearBuffer() {
    bufferChunks = [];
    bufferTotalLen = 0;
  },

  disconnect() {
    connectSeq += 1;
    activeTerminalWorkspace = null;
    if (terminalHandle) {
      const handle = terminalHandle;
      terminalHandle = null;
      handle.close();
    }
    bufferChunks = [];
    bufferTotalLen = 0;
    set({ status: 'idle', error: null });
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
