import { PermissionsAndroid } from 'react-native';
import { create } from 'zustand';
import { OrchNative } from '../native/OrchNative';
import { orchApi } from './apiClient';

export const DICTATION_BAR_COUNT = 28;
const EMPTY_LEVELS = new Array<number>(DICTATION_BAR_COUNT).fill(0.08);

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = globalThis.atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export interface DictationCallbacks {
  getText: () => string;
  setText: (next: string) => void;
}

let dictationWs: WebSocket | null = null;
let audioChunkSub: { remove(): void } | null = null;
let dictationGen = 0;

export interface DictationState {
  dictating: boolean;
  connecting: boolean;
  levels: number[];
  error: string | null;
  start(callbacks: DictationCallbacks): Promise<void>;
  stop(): Promise<void>;
  clearError(): void;
}

export const useDictationStore = create<DictationState>((set, get) => ({
  dictating: false,
  connecting: false,
  levels: EMPTY_LEVELS,
  error: null,

  async start(callbacks) {
    if (get().dictating || get().connecting) return;

    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    );
    if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
      set({ error: 'Microphone permission is required for dictation' });
      return;
    }

    const gen = ++dictationGen;
    set({
      connecting: true,
      error: null,
      levels: EMPTY_LEVELS,
    });

    const initial = callbacks.getText().trimEnd();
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
      const merged = initial
        ? spoken
          ? `${initial} ${spoken}`
          : initial
        : spoken;
      callbacks.setText(merged);
    };

    try {
      const { token } = await orchApi.getTranscribeToken();
      if (gen !== dictationGen) return;

      const wsUrl = `wss://streaming.assemblyai.com/v3/ws?token=${encodeURIComponent(token)}&sample_rate=16000&format_turns=true`;
      const ws = new WebSocket(wsUrl);
      dictationWs = ws;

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
              dictationWs.send(bytes.slice().buffer);
            }
            set((s) => ({
              levels: [...s.levels.slice(1), Math.max(0.08, level)],
            }));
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
    set({
      dictating: false,
      connecting: false,
      levels: EMPTY_LEVELS,
    });
  },

  clearError() {
    set({ error: null });
  },
}));
