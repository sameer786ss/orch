import { PermissionsAndroid } from 'react-native';
import { create } from 'zustand';
import { OrchNative } from '../native/OrchNative';
import { base64ToUint8Array } from '../utils/formatting';
import { orchApi } from './apiClient';

export const DICTATION_BAR_COUNT = 28;
const WS_CONNECT_TIMEOUT_MS = 10_000;

export interface DictationCallbacks {
  getText: () => string;
  setText: (next: string) => void;
}

let dictationWs: WebSocket | null = null;
let audioChunkSub: { remove(): void } | null = null;
let connectTimer: ReturnType<typeof setTimeout> | null = null;
let dictationGen = 0;

let latestLevels: number[] = new Array<number>(DICTATION_BAR_COUNT).fill(0.08);
const levelListeners = new Set<(levels: number[]) => void>();

export function subscribeDictationLevels(
  listener: (levels: number[]) => void,
): () => void {
  levelListeners.add(listener);
  listener(latestLevels);
  return () => {
    levelListeners.delete(listener);
  };
}

function pushLevel(level: number): void {
  const next = [...latestLevels.slice(1), Math.max(0.08, level)];
  latestLevels = next;
  for (const cb of levelListeners) {
    cb(next);
  }
}

function resetLevels(): void {
  latestLevels = new Array<number>(DICTATION_BAR_COUNT).fill(0.08);
  for (const cb of levelListeners) {
    cb(latestLevels);
  }
}

export interface DictationState {
  dictating: boolean;
  connecting: boolean;
  permissionBlocked: boolean;
  error: string | null;
  start(callbacks: DictationCallbacks): Promise<void>;
  stop(): Promise<void>;
  clearError(): void;
}

export const useDictationStore = create<DictationState>((set, get) => ({
  dictating: false,
  connecting: false,
  permissionBlocked: false,
  error: null,

  async start(callbacks) {
    if (get().dictating || get().connecting) return;

    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    );
    if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
      set({
        permissionBlocked: granted === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN,
        error: 'Microphone permission is required for dictation',
      });
      return;
    }

    const gen = ++dictationGen;
    resetLevels();
    set({
      connecting: true,
      permissionBlocked: false,
      error: null,
    });

    let lastInserted = '';
    const applySpokenText = (spoken: string) => {
      if (gen !== dictationGen) return;
      const current = callbacks.getText();
      let base = current;
      if (lastInserted && current.endsWith(lastInserted)) {
        base = current.slice(0, current.length - lastInserted.length).trimEnd();
      } else if (lastInserted && current.includes(lastInserted)) {
        const idx = current.lastIndexOf(lastInserted);
        const before = current.slice(0, idx).trimEnd();
        const after = current.slice(idx + lastInserted.length).trimStart();
        const combined = [before, spoken, after].filter(Boolean).join(' ');
        lastInserted = spoken;
        callbacks.setText(combined);
        return;
      } else {
        base = current.trimEnd();
      }

      const next = base ? (spoken ? `${base} ${spoken}` : base) : spoken;
      lastInserted = spoken;
      callbacks.setText(next);
    };

    let finalizedSegments: string[] = [];
    const updateTranscript = (partial: string, isFinalFormatted: boolean) => {
      if (gen !== dictationGen) return;
      const clean = partial.trim();
      if (isFinalFormatted && clean) {
        finalizedSegments = [...finalizedSegments, clean];
      }
      const spoken = isFinalFormatted
        ? finalizedSegments.join(' ')
        : [...finalizedSegments, clean].filter(Boolean).join(' ');
      applySpokenText(spoken);
    };

    try {
      const { token } = await orchApi.getTranscribeToken();
      if (gen !== dictationGen) return;

      const wsUrl = `wss://streaming.assemblyai.com/v3/ws?token=${encodeURIComponent(token)}&sample_rate=16000&format_turns=true`;
      const ws = new WebSocket(wsUrl);
      dictationWs = ws;

      connectTimer = setTimeout(() => {
        if (gen !== dictationGen || ws.readyState === WebSocket.OPEN) return;
        set({ error: 'Voice transcription connection timed out' });
        void get().stop();
      }, WS_CONNECT_TIMEOUT_MS);

      ws.onmessage = (event) => {
        if (gen !== dictationGen || typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            transcript?: string;
            end_of_turn?: boolean;
            turn_is_formatted?: boolean;
            error?: string;
          };
          if (msg.type === 'Turn') {
            updateTranscript(
              msg.transcript || '',
              Boolean(msg.end_of_turn && msg.turn_is_formatted),
            );
          } else if (msg.type === 'error' && msg.error) {
            set({ error: msg.error });
            void get().stop();
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onerror = () => {
        if (gen !== dictationGen) return;
        set({ error: 'Voice transcription connection failed' });
        void get().stop();
      };

      ws.onclose = () => {
        if (gen !== dictationGen) return;
        if (get().dictating || get().connecting) {
          void get().stop();
        }
      };

      ws.onopen = async () => {
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        if (gen !== dictationGen || dictationWs !== ws) {
          try {
            ws.close();
          } catch {}
          return;
        }
        try {
          audioChunkSub?.remove();
          audioChunkSub = OrchNative.addListener('onAudioChunk', ({ pcmBase64, level }) => {
            if (gen !== dictationGen) return;
            if (dictationWs?.readyState === WebSocket.OPEN) {
              const bytes = base64ToUint8Array(pcmBase64);
              dictationWs.send(bytes);
            }
            pushLevel(level);
          });
          await OrchNative.startAudioCapture();
          if (gen !== dictationGen) {
            OrchNative.stopAudioCapture();
            return;
          }
          set({ dictating: true, connecting: false });
        } catch (err) {
          if (gen !== dictationGen) return;
          set({
            dictating: false,
            connecting: false,
            error:
              err instanceof Error ? err.message : 'Microphone failed to start',
          });
          void get().stop();
        }
      };
    } catch (err) {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      if (gen !== dictationGen) return;
      set({
        dictating: false,
        connecting: false,
        error:
          err instanceof Error ? err.message : 'Failed to start dictation',
      });
    }
  },

  async stop() {
    dictationGen += 1;
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
    audioChunkSub?.remove();
    audioChunkSub = null;
    try {
      OrchNative.stopAudioCapture();
    } catch {
      // Ignore
    }
    const ws = dictationWs;
    dictationWs = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'Terminate' }));
        }
        ws.close();
      } catch {
        // Ignore
      }
    }
    resetLevels();
    set({
      dictating: false,
      connecting: false,
    });
  },

  clearError() {
    set({ error: null, permissionBlocked: false });
  },
}));
