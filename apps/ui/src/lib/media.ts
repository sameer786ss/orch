import { StreamingTranscriber } from "assemblyai";
import { startPcm16Capture, type PcmCaptureHandle } from "./pcmAudioWorklet";
import { api, errorMessage } from "./transport";

export type DictationEvent =
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  | { type: "stopped" }
  | { type: "error"; message: string };

let dictationHandle: PcmCaptureHandle | null = null;
let activeTranscriber: StreamingTranscriber | null = null;
let dictationCb: ((ev: DictationEvent) => void) | null = null;

export async function startDictation(cb: (ev: DictationEvent) => void): Promise<void> {
  await stopDictation(false);

  const { data, error } = await api.POST("/v1/gateway/transcribe/token");
  if (error || !data?.token) {
    throw new Error(errorMessage(error ?? "Failed to acquire voice transcription token"));
  }

  dictationCb = cb;
  const transcriber = new StreamingTranscriber({
    token: data.token,
    sampleRate: 16_000,
    formatTurns: true,
  });
  activeTranscriber = transcriber;

  transcriber.on("turn", (turn) => {
    const text = turn.transcript ?? "";
    if (!text.trim()) return;
    dictationCb?.({
      type: turn.end_of_turn ? "final" : "partial",
      text,
    });
  });

  transcriber.on("error", (err) => {
    dictationCb?.({
      type: "error",
      message: err instanceof Error ? err.message : "Voice transcription failed",
    });
  });

  transcriber.on("close", () => {
    if (activeTranscriber === transcriber) {
      activeTranscriber = null;
      const notify = dictationCb;
      dictationCb = null;
      notify?.({ type: "stopped" });
    }
  });

  try {
    await transcriber.connect();
    dictationHandle = await startPcm16Capture((pcmBytes) => {
      if (activeTranscriber === transcriber) {
        transcriber.sendAudio(pcmBytes);
      }
    });
  } catch (err) {
    if (activeTranscriber === transcriber) {
      activeTranscriber = null;
    }
    dictationCb = null;
    await transcriber.close().catch(() => undefined);
    throw err;
  }
}

export async function stopDictation(emitStopped = true): Promise<void> {
  const handle = dictationHandle;
  const transcriber = activeTranscriber;
  const cb = dictationCb;
  dictationHandle = null;
  activeTranscriber = null;
  dictationCb = null;
  if (handle) await handle.stop();
  if (transcriber) {
    await transcriber.close().catch(() => undefined);
  }
  if (emitStopped) cb?.({ type: "stopped" });
}
