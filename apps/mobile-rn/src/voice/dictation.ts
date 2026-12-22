import { useAudioRecorder, type AudioDataEvent } from "@siteed/audio-studio";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, PermissionsAndroid } from "react-native";
import { api, errorMessage } from "../api/client";
import { captureSentryError } from "../telemetry/sentry";

const SAMPLE_RATE = 16_000;
const MAX_DURATION_MS = 120_000;
const MAX_BYTES = SAMPLE_RATE * 2 * (MAX_DURATION_MS / 1000);

export type DictationStatus = "idle" | "connecting" | "recording" | "stopping";

interface DictationCallbacks {
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (message: string) => void;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function useVoiceDictation(callbacks: DictationCallbacks) {
  const [status, setStatus] = useState<DictationStatus>("idle");
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const wsRef = useRef<WebSocket | null>(null);
  const genRef = useRef(0);
  const totalBytesRef = useRef(0);
  const recorder = useAudioRecorder();

  const cleanup = useCallback(async (sendTerminate: boolean) => {
    const ws = wsRef.current;
    wsRef.current = null;
    try {
      await recorder.stopRecording();
    } catch {
      // Recorder already idle
    }
    if (ws) {
      try {
        if (sendTerminate && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "Terminate" }));
        }
        ws.close(1000, "Stopped");
      } catch {
        // Socket already closed
      }
    }
    totalBytesRef.current = 0;
    setStatus("idle");
  }, [recorder]);

  const stop = useCallback(async () => {
    genRef.current += 1;
    setStatus("stopping");
    await cleanup(true);
  }, [cleanup]);

  const cancel = useCallback(async () => {
    genRef.current += 1;
    await cleanup(false);
  }, [cleanup]);

  const start = useCallback(async () => {
    if (status !== "idle") return;
    const myGen = ++genRef.current;
    setStatus("connecting");
    totalBytesRef.current = 0;

    try {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      );
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        setStatus("idle");
        callbacksRef.current.onError("Microphone permission is required for voice input.");
        return;
      }

      const { data, error } = await api.POST("/v1/gateway/transcribe/token");
      if (myGen !== genRef.current) return;
      if (error || !data?.token) {
        throw new Error(errorMessage(error ?? "Unable to start voice transcription"));
      }

      const wsUrl = new URL("wss://streaming.assemblyai.com/v3/ws");
      wsUrl.searchParams.set("sample_rate", String(SAMPLE_RATE));
      wsUrl.searchParams.set("format_turns", "true");
      wsUrl.searchParams.set("token", data.token);

      const ws = new WebSocket(wsUrl.toString());
      wsRef.current = ws;

      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve();
        ws.onerror = () => reject(new Error("Dictation stream failed to connect."));
      });

      if (myGen !== genRef.current) {
        ws.close(1000, "Cancelled");
        return;
      }

      ws.onmessage = (event) => {
        if (myGen !== genRef.current || typeof event.data !== "string") return;
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            transcript?: string;
            end_of_turn?: boolean;
            turn_is_formatted?: boolean;
            error?: string;
          };
          if (msg.type === "Turn") {
            const text = msg.transcript?.trim() ?? "";
            if (!text) return;
            const isFinal = msg.end_of_turn === true && msg.turn_is_formatted !== false;
            if (isFinal) {
              callbacksRef.current.onFinal(text);
            } else {
              callbacksRef.current.onPartial(text);
            }
          } else if (msg.type === "Termination") {
            void cleanup(false);
          } else if (msg.type === "Error") {
            callbacksRef.current.onError(msg.error || "Transcription error");
            void cleanup(false);
          }
        } catch (err) {
          captureSentryError(err, { area: "dictation", action: "ws_decode" });
        }
      };

      ws.onerror = () => {
        if (myGen !== genRef.current) return;
        callbacksRef.current.onError("Dictation stream disconnected.");
        void cleanup(false);
      };

      await recorder.startRecording({
        sampleRate: SAMPLE_RATE,
        channels: 1,
        encoding: "pcm_16bit",
        interval: 100,
        onAudioStream: async (event: AudioDataEvent) => {
          if (myGen !== genRef.current) return;
          if (typeof event.data !== "string" || !event.data) return;
          const sock = wsRef.current;
          if (!sock || sock.readyState !== WebSocket.OPEN) return;

          const bytes = decodeBase64ToBytes(event.data);
          const remaining = Math.max(0, MAX_BYTES - totalBytesRef.current);
          if (remaining <= 0) {
            void stop();
            return;
          }
          const slice = bytes.byteLength > remaining ? bytes.subarray(0, remaining) : bytes;
          totalBytesRef.current += slice.byteLength;
          sock.send(slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength));
          if (totalBytesRef.current >= MAX_BYTES) {
            void stop();
          }
        },
      });

      if (myGen !== genRef.current) {
        await cleanup(false);
        return;
      }
      setStatus("recording");
    } catch (err) {
      if (myGen !== genRef.current) return;
      captureSentryError(err, { area: "dictation", action: "start" });
      callbacksRef.current.onError(errorMessage(err));
      await cleanup(false);
    }
  }, [cleanup, recorder, status, stop]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next !== "active" && wsRef.current) {
        void stop();
      }
    });
    return () => {
      sub.remove();
      if (wsRef.current) {
        void cancel();
      }
    };
  }, [cancel, stop]);

  return {
    status,
    isRecording: status === "recording" || status === "connecting",
    start,
    stop,
    cancel,
  };
}
