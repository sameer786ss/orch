import { PermissionsAndroid } from 'react-native';
import { create } from 'zustand';
import { openAssemblyAiDictation, type AssemblyAiDictationHandle } from '@orch/api-client';
import { OrchNative } from '../../modules/orch-native';
import { base64ToUint8Array } from '../utils/formatting';
import { orchApi } from './apiClient';

export const DICTATION_BAR_COUNT = 28;
const WS_CONNECT_TIMEOUT_MS = 10_000;

export interface DictationCallbacks {
  getText: () => string;
  setText: (next: string) => void;
}

let dictationHandle: AssemblyAiDictationHandle | null = null;
let audioChunkSub: { remove(): void } | null = null;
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

      const handle = openAssemblyAiDictation({
        token,
        sampleRate: 16_000,
        connectTimeoutMs: WS_CONNECT_TIMEOUT_MS,
        onOpen: () => {
          if (gen !== dictationGen || dictationHandle !== handle) {
            handle.close(false);
            return;
          }
          audioChunkSub?.remove();
          audioChunkSub = OrchNative.addListener('onAudioChunk', ({ pcmBase64, level }) => {
            if (gen !== dictationGen) return;
            dictationHandle?.sendAudio(base64ToUint8Array(pcmBase64));
            pushLevel(level);
          });
          void OrchNative.startAudioCapture()
            .then(() => {
              if (gen !== dictationGen) {
                OrchNative.stopAudioCapture();
                return;
              }
              set({ dictating: true, connecting: false });
            })
            .catch((err) => {
              if (gen !== dictationGen) return;
              set({
                dictating: false,
                connecting: false,
                error:
                  err instanceof Error ? err.message : 'Microphone failed to start',
              });
              void get().stop();
            });
        },
        onTurn: ({ transcript, isFinalFormatted }) => {
          if (gen !== dictationGen) return;
          updateTranscript(transcript, isFinalFormatted);
        },
        onError: (message) => {
          if (gen !== dictationGen) return;
          set({ error: message });
          void get().stop();
        },
        onClose: () => {
          if (gen !== dictationGen) return;
          if (get().dictating || get().connecting) {
            void get().stop();
          }
        },
      });
      dictationHandle = handle;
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
    const handle = dictationHandle;
    dictationHandle = null;
    handle?.close(true);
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
