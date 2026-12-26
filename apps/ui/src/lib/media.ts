import { openAssemblyAiDictation, type AssemblyAiDictationHandle } from "@orch/api-client";
import { startPcm16Capture, type PcmCaptureHandle } from "./pcmAudioWorklet";
import { api, errorMessage } from "./transport";

export type DictationEvent =
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  | { type: "stopped" }
  | { type: "error"; message: string };

let dictationHandle: PcmCaptureHandle | null = null;
let activeDictation: AssemblyAiDictationHandle | null = null;
let dictationCb: ((ev: DictationEvent) => void) | null = null;
let dictationGen = 0;

export async function startDictation(cb: (ev: DictationEvent) => void): Promise<void> {
  const myGen = ++dictationGen;
  await stopDictation(false);
  if (dictationGen !== myGen) return;

  const { data, error } = await api.POST("/v1/gateway/transcribe/token");
  if (dictationGen !== myGen) return;
  if (error || !data?.token) {
    throw new Error(errorMessage(error ?? "Failed to acquire voice transcription token"));
  }

  dictationCb = cb;

  await new Promise<void>((resolve, reject) => {
    let opened = false;
    const client = openAssemblyAiDictation({
      token: data.token,
      sampleRate: 16_000,
      connectTimeoutMs: 10_000,
      onOpen: () => {
        opened = true;
        if (dictationGen !== myGen || activeDictation !== client) {
          client.close(false);
          resolve();
          return;
        }
        void startPcm16Capture((pcmBytes) => {
          if (activeDictation === client) {
            client.sendAudio(pcmBytes);
          }
        })
          .then((handle) => {
            if (dictationGen !== myGen || activeDictation !== client) {
              void handle.stop();
              client.close(false);
            } else {
              dictationHandle = handle;
            }
            resolve();
          })
          .catch((err) => {
            if (activeDictation === client) {
              activeDictation = null;
              dictationCb = null;
            }
            client.close(false);
            reject(err);
          });
      },
      onTurn: ({ transcript, endOfTurn }) => {
        if (!transcript.trim() || activeDictation !== client) return;
        dictationCb?.({
          type: endOfTurn ? "final" : "partial",
          text: transcript,
        });
      },
      onError: (message) => {
        if (activeDictation === client) {
          activeDictation = null;
          const notify = dictationCb;
          dictationCb = null;
          if (!opened) {
            reject(new Error(message));
          } else {
            notify?.({ type: "error", message });
          }
        }
      },
      onClose: () => {
        if (activeDictation === client) {
          activeDictation = null;
          const notify = dictationCb;
          dictationCb = null;
          if (!opened) {
            reject(new Error("Voice transcription connection closed"));
          } else {
            notify?.({ type: "stopped" });
          }
        }
      },
    });
    activeDictation = client;
  });
}

export async function stopDictation(emitStopped = true): Promise<void> {
  if (emitStopped) dictationGen += 1;
  const handle = dictationHandle;
  const client = activeDictation;
  const cb = dictationCb;
  dictationHandle = null;
  activeDictation = null;
  dictationCb = null;
  if (handle) await handle.stop();
  client?.close(true);
  if (emitStopped) cb?.({ type: "stopped" });
}
