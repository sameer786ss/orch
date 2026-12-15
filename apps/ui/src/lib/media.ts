import {
  DEFAULT_CLOUD_API_URL,
  createOrchClient,
  type TerminalClientFrameDto,
  type TerminalServerFrameDto,
} from "@orch/api-client";
import { StreamingTranscriber } from "assemblyai";
import { startPcm16Capture, type PcmCaptureHandle } from "./pcmAudioWorklet";

export type DictationEvent =
  | { type: "partial"; text: string }
  | { type: "final"; text: string }
  | { type: "stopped" }
  | { type: "error"; message: string };

export type TerminalEvent =
  | { type: "data"; data: string }
  | { type: "exit"; code: number | null }
  | { type: "error"; message: string };

const UTF8_ENCODER = new TextEncoder();
const activeCloudTerminals = new Map<string, WebSocket>();
let dictationHandle: PcmCaptureHandle | null = null;
let activeTranscriber: StreamingTranscriber | null = null;
let dictationCb: ((ev: DictationEvent) => void) | null = null;

export function newId(): string {
  return crypto.randomUUID();
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "object" && e !== null) {
    const obj = e as { error?: unknown; message?: unknown };
    if (typeof obj.error === "string" && obj.error) return obj.error;
    if (typeof obj.message === "string" && obj.message) return obj.message;
  }
  if (typeof e === "string" && e) return e;
  return "Unexpected error";
}

export const webSessionCloudApi = createOrchClient({
  baseUrl: DEFAULT_CLOUD_API_URL,
  getToken: () => null,
  credentials: "include",
});

export async function openCloudDictation(
  token: string,
  cb: (ev: DictationEvent) => void,
): Promise<void> {
  await stopCloudDictation();
  dictationCb = cb;

  const transcriber = new StreamingTranscriber({
    token,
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
    }
    dictationCb?.({ type: "stopped" });
  });

  await transcriber.connect();

  dictationHandle = await startPcm16Capture((pcmBytes) => {
    if (activeTranscriber === transcriber) {
      transcriber.sendAudio(pcmBytes);
    }
  });
}

export async function stopCloudDictation(): Promise<void> {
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
  cb?.({ type: "stopped" });
}

export async function openCloudTerminal(
  termId: string,
  workspaceUri: string,
  cols: number,
  rows: number,
  onEvent: (ev: TerminalEvent) => void,
): Promise<void> {
  const wsBase = DEFAULT_CLOUD_API_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  const url = new URL(`${wsBase}/v1/terminal/ws`);
  url.searchParams.set("workspaceUri", workspaceUri);
  url.searchParams.set("cols", String(cols));
  url.searchParams.set("rows", String(rows));

  const ws = new WebSocket(url.toString());
  ws.binaryType = "arraybuffer";
  activeCloudTerminals.set(termId, ws);

  const decoder = new TextDecoder("utf-8", { fatal: false });
  let exited = false;

  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("Terminal WebSocket connection failed"));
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
      if (activeCloudTerminals.get(termId) === ws) {
        activeCloudTerminals.delete(termId);
      }
      const trailing = decoder.decode();
      if (trailing) onEvent({ type: "data", data: trailing });
      if (!exited) {
        exited = true;
        onEvent({ type: "exit", code: null });
      }
    };
  });
}

export function writeCloudTerminal(termId: string, data: string): void {
  const ws = activeCloudTerminals.get(termId);
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(UTF8_ENCODER.encode(data));
  }
}

export function resizeCloudTerminal(termId: string, cols: number, rows: number): void {
  const ws = activeCloudTerminals.get(termId);
  if (ws?.readyState === WebSocket.OPEN) {
    const frame: TerminalClientFrameDto = { type: "resize", cols, rows };
    ws.send(JSON.stringify(frame));
  }
}

export function closeCloudTerminal(termId: string): void {
  const ws = activeCloudTerminals.get(termId);
  if (!ws) return;
  activeCloudTerminals.delete(termId);
  ws.close();
}
