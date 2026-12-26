import { createParser, type EventSourceMessage } from "eventsource-parser";
import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "./schema.d.ts";

export type * from "./schema.d.ts";

export type ApiErrorDto = components["schemas"]["ApiError"];
export type ApprovalDecision = components["schemas"]["ApprovalDecision"];
export type AttachmentInputDto = components["schemas"]["AttachmentInput"];
export type AuthExchangeResponseDto = components["schemas"]["AuthExchangeResponse"];
export type AuthUserDto = components["schemas"]["AuthUser"];
export type BootstrapResponseDto = components["schemas"]["BootstrapResponse"];
export type BudgetStatusDto = components["schemas"]["BudgetStatus"];
export type ClientLimitsDto = components["schemas"]["ClientLimits"];
export type ComposioToolkitDto = components["schemas"]["ComposioToolkit"];
export type DirEntryDto = components["schemas"]["DirEntry"];
export type FileContentResponseDto = components["schemas"]["FileContentResponse"];
export type FileListResponseDto = components["schemas"]["FileListResponse"];
export type FileSearchMatchDto = components["schemas"]["FileSearchMatch"];
export type FileSearchResponseDto = components["schemas"]["FileSearchResponse"];
export type InteractionDto = components["schemas"]["Interaction"];
export type ModelModalitiesDto = components["schemas"]["ModelModalities"];
export type ModelOptionDto = components["schemas"]["ModelOption"];
export type RunInfoDto = components["schemas"]["RunInfo"];
export type RunStatus = components["schemas"]["RunStatus"];
export type StartRunResponseDto = components["schemas"]["StartRunResponse"];
export type TaskStepDto = components["schemas"]["TaskStep"];
export type TaskStepStatus = components["schemas"]["TaskStepStatus"];
export type TerminalClientFrameDto = components["schemas"]["TerminalClientFrame"];
export type TerminalServerFrameDto = components["schemas"]["TerminalServerFrame"];
export type ThinkingLevel = components["schemas"]["ThinkingLevel"];
export type ThreadSnapshotResponseDto = components["schemas"]["ThreadSnapshotResponse"];
export type ThreadStatusDto = components["schemas"]["ThreadStatus"];
export type ThreadSummaryDto = components["schemas"]["ThreadSummary"];
export type TimelineBlockDto = components["schemas"]["TimelineBlock"];
export type ToolDisplayDto = components["schemas"]["ToolDisplay"];
export type ToolIcon = components["schemas"]["ToolIcon"];
export type ToolPolicyDto = components["schemas"]["ToolPolicy"];
export type TranscribeTokenResponseDto = components["schemas"]["TranscribeTokenResponse"];
export type UserEventDto = components["schemas"]["UserEvent"];
export type ViewerKind = components["schemas"]["ViewerKind"];
export type WorkedItemDto = components["schemas"]["WorkedItem"];
export type WorkedThoughtItemDto = components["schemas"]["WorkedThoughtItem"];
export type WorkedToolCallItemDto = components["schemas"]["WorkedToolCallItem"];
export type WorkspaceRefDto = components["schemas"]["WorkspaceRef"];

export interface DesktopAuthTokens {
  idToken: string;
  expiresAt: number;
  user: AuthUserDto;
}

export const DEFAULT_CLOUD_API_URL = "https://api.orch.live";

export const ERROR_CODES = {
  UNAUTHENTICATED: "UNAUTHENTICATED",
  FORBIDDEN: "FORBIDDEN",
  GOOGLE_ACCOUNT_REQUIRED: "GOOGLE_ACCOUNT_REQUIRED",
  PHONE_VERIFICATION_REQUIRED: "PHONE_VERIFICATION_REQUIRED",
  PHONE_ALREADY_USED: "PHONE_ALREADY_USED",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  RATE_LIMITED: "RATE_LIMITED",
  BAD_REQUEST: "BAD_REQUEST",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  UNAVAILABLE: "UNAVAILABLE",
  UPSTREAM_ERROR: "UPSTREAM_ERROR",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export interface OrchClientOptions {
  baseUrl: string;
  getToken: () => Promise<string | null> | string | null;
  fetch?: typeof globalThis.fetch;
  credentials?: RequestCredentials;
}

export class OrchHttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "OrchHttpError";
    this.status = status;
    this.code = code;
  }
}

export function formatHttpError(status: number, errorBody: unknown): string {
  if (
    errorBody &&
    typeof errorBody === "object" &&
    "error" in errorBody &&
    typeof (errorBody as { error?: unknown }).error === "string"
  ) {
    return (errorBody as { error: string }).error;
  }
  return `HTTP ${status}`;
}

export function toOrchHttpError(status: number, errorBody: unknown): OrchHttpError {
  const code =
    errorBody &&
    typeof errorBody === "object" &&
    "code" in errorBody &&
    typeof (errorBody as { code?: unknown }).code === "string"
      ? (errorBody as { code: string }).code
      : `HTTP_${status}`;
  return new OrchHttpError(status, code, formatHttpError(status, errorBody));
}

export type OrchFetchClient = ReturnType<typeof createOrchClient>;

export function createOrchClient(options: OrchClientOptions) {
  const cleanBase = options.baseUrl.replace(/\/+$/, "");
  const client = createClient<paths>({
    baseUrl: cleanBase,
    fetch: options.fetch,
    credentials: options.credentials,
  });

  const authMiddleware: Middleware = {
    async onRequest({ request }) {
      const token = await options.getToken();
      if (token) {
        request.headers.set("Authorization", `Bearer ${token}`);
      }
      return request;
    },
  };

  client.use(authMiddleware);
  return client;
}

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === "AbortError" || err.message.toLowerCase().includes("aborted"))
  );
}

export async function* streamSseJson<T>(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
  onSseId?: (id: string) => void,
): AsyncGenerator<T, void, unknown> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const queued: T[] = [];
  let streamErr: OrchHttpError | null = null;

  const parser = createParser({
    onEvent(msg: EventSourceMessage) {
      if (msg.id && !msg.id.includes("\0")) {
        onSseId?.(msg.id);
      }
      const data = msg.data?.trim();
      if (!data || data === "heartbeat" || msg.event === "heartbeat") {
        return;
      }
      if (msg.event === "error") {
        let parsedErr: unknown;
        try {
          parsedErr = JSON.parse(data);
        } catch {
          parsedErr = { error: data };
        }
        const status =
          typeof (parsedErr as { status?: unknown })?.status === "number"
            ? (parsedErr as { status: number }).status
            : 500;
        streamErr = toOrchHttpError(status, parsedErr);
        return;
      }
      try {
        queued.push(JSON.parse(data) as T);
      } catch {
        // Ignore non-JSON keepalive payloads
      }
    },
  });

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let completed = false;
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (value) {
        parser.feed(decoder.decode(value, { stream: true }));
        while (queued.length > 0) {
          yield queued.shift()!;
        }
        if (streamErr) {
          throw streamErr;
        }
      }
    }
    const tail = decoder.decode();
    if (tail) {
      parser.feed(tail);
      while (queued.length > 0) {
        yield queued.shift()!;
      }
      if (streamErr) {
        throw streamErr;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!completed) {
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}

export async function streamUserEvents(
  client: OrchFetchClient,
  params: {
    workspaceUri?: string;
    lastEventId?: string | null;
    signal?: AbortSignal;
    onSseId?: (id: string) => void;
  } = {},
): Promise<AsyncGenerator<UserEventDto, void, unknown>> {
  const headers: Record<string, string> = { Accept: "text/event-stream" };
  if (params.lastEventId) {
    headers["Last-Event-ID"] = params.lastEventId;
  }
  const res = await client.GET("/v1/events", {
    params: params.workspaceUri
      ? { query: { workspaceUri: params.workspaceUri } }
      : undefined,
    headers,
    parseAs: "stream",
    signal: params.signal,
  });
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error);
  }
  return streamSseJson<UserEventDto>(res.data, params.signal, params.onSseId);
}

export interface UserEventStreamControllerOptions {
  subscribe: (params: {
    signal: AbortSignal;
    lastEventId: string | null;
    onEvent: (event: UserEventDto) => void;
    onSseId: (id: string) => void;
  }) => Promise<void>;
  onEvent: (event: UserEventDto) => void;
  onUnauthorized: () => void;
  onDisconnect?: (consecutiveFailures: number, error: unknown) => void;
  baseRetryMs?: number;
  maxRetryMs?: number;
  jitter?: boolean;
}

export interface UserEventStreamController {
  start: () => void;
  stop: () => void;
  resetCursor: () => void;
  isRunning: () => boolean;
}

export function createUserEventStreamController(
  options: UserEventStreamControllerOptions,
): UserEventStreamController {
  const baseRetryMs = options.baseRetryMs ?? 1_000;
  const maxRetryMs = options.maxRetryMs ?? 30_000;
  const useJitter = options.jitter ?? true;

  let controller: AbortController | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let lastEventId: string | null = null;

  const stop = () => {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (controller) {
      controller.abort();
      controller = null;
    }
  };

  const start = () => {
    if (controller) return;
    const ac = new AbortController();
    controller = ac;
    let consecutiveFailures = 0;

    const handleEvent = (ev: UserEventDto) => {
      consecutiveFailures = 0;
      if (ev.seq > 0) {
        lastEventId = String(ev.seq);
      }
      options.onEvent(ev);
    };

    const runLoop = async () => {
      while (!ac.signal.aborted) {
        const startedAt = Date.now();
        try {
          await options.subscribe({
            signal: ac.signal,
            lastEventId,
            onEvent: handleEvent,
            onSseId: (id) => {
              lastEventId = id;
            },
          });
          if (Date.now() - startedAt > 5_000) {
            consecutiveFailures = 0;
          } else {
            consecutiveFailures += 1;
          }
        } catch (err) {
          if (ac.signal.aborted || isAbortError(err)) break;
          if (err instanceof OrchHttpError && err.status === 401) {
            options.onUnauthorized();
            break;
          }
          consecutiveFailures += 1;
          options.onDisconnect?.(consecutiveFailures, err);
        }
        if (ac.signal.aborted) break;
        const backoff = Math.min(
          maxRetryMs,
          baseRetryMs * Math.pow(2, Math.max(0, consecutiveFailures - 1)),
        );
        const delayMs =
          consecutiveFailures === 0
            ? baseRetryMs
            : useJitter
              ? backoff * (0.75 + Math.random() * 0.5)
              : backoff;
        await new Promise<void>((resolve) => {
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            resolve();
          }, delayMs);
        });
      }
      if (controller === ac) {
        controller = null;
      }
    };

    void runLoop();
  };

  return {
    start,
    stop,
    resetCursor: () => {
      lastEventId = null;
    },
    isRunning: () => controller !== null,
  };
}

export async function readRawFileBlob(
  client: OrchFetchClient,
  params: { workspaceUri: string; path: string; signal?: AbortSignal },
): Promise<Blob> {
  const res = await client.GET("/v1/files/content", {
    params: {
      query: { workspaceUri: params.workspaceUri, path: params.path, raw: true },
    },
    parseAs: "blob",
    signal: params.signal,
  });
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error);
  }
  const rawData: unknown = res.data;
  if (!(rawData instanceof Blob)) {
    throw new OrchHttpError(500, "INVALID_RESPONSE", "Expected binary Blob response");
  }
  return rawData;
}

const UTF8_ENCODER = new TextEncoder();

export interface TerminalSocketOptions {
  baseUrl: string;
  workspaceUri: string;
  cols: number;
  rows: number;
  token?: string | null;
  authInQuery?: boolean;
  connectTimeoutMs?: number;
  onOpen?: () => void;
  onData: (data: string) => void;
  onExit: (code: number | null) => void;
  onError: (message: string, opened: boolean) => void;
  onClose?: (info: { opened: boolean; exited: boolean; code?: number; reason?: string }) => void;
}

export interface TerminalSocketHandle {
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
  isActive: () => boolean;
}

export function openTerminalWebSocket(options: TerminalSocketOptions): TerminalSocketHandle {
  const wsBase = options.baseUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
  const query = [
    `workspaceUri=${encodeURIComponent(options.workspaceUri)}`,
    `cols=${encodeURIComponent(String(options.cols))}`,
    `rows=${encodeURIComponent(String(options.rows))}`,
  ];
  if (options.authInQuery && options.token) {
    query.push(`token=${encodeURIComponent(options.token)}`);
  }
  const url = `${wsBase}/v1/terminal/ws?${query.join("&")}`;

  type HeaderWebSocketCtor = new (
    u: string,
    protocols?: string | string[] | null,
    opts?: { headers?: Record<string, string> },
  ) => WebSocket;

  const ws =
    !options.authInQuery && options.token
      ? new (WebSocket as unknown as HeaderWebSocketCtor)(url, [], {
          headers: { Authorization: `Bearer ${options.token}` },
        })
      : new WebSocket(url);

  ws.binaryType = "arraybuffer";

  const decoder = new TextDecoder("utf-8", { fatal: false });
  let opened = false;
  let exited = false;
  let closedManually = false;

  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  const clearTimer = () => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  if (options.connectTimeoutMs && options.connectTimeoutMs > 0) {
    connectTimer = setTimeout(() => {
      if (closedManually || opened) return;
      closedManually = true;
      try {
        ws.close();
      } catch {
        // Ignore close error on timeout
      }
      options.onError("Terminal connection timed out", false);
    }, options.connectTimeoutMs);
  }

  ws.onopen = () => {
    clearTimer();
    if (closedManually) {
      try {
        ws.close();
      } catch {}
      return;
    }
    opened = true;
    options.onOpen?.();
  };

  ws.onmessage = (ev) => {
    if (closedManually) return;
    if (ev.data instanceof ArrayBuffer) {
      const text = decoder.decode(new Uint8Array(ev.data), { stream: true });
      if (text) options.onData(text);
    } else if (typeof ev.data === "string") {
      try {
        const frame = JSON.parse(ev.data) as TerminalServerFrameDto;
        if (frame && typeof frame === "object" && !Array.isArray(frame)) {
          if (frame.type === "exit") {
            exited = true;
            const trailing = decoder.decode();
            if (trailing) options.onData(trailing);
            options.onExit(frame.code);
            return;
          }
          if (frame.type === "error") {
            options.onError(frame.message || "Terminal error", opened);
            return;
          }
        }
      } catch {
        // Raw text output
      }
      options.onData(ev.data);
    }
  };

  ws.onerror = (ev) => {
    clearTimer();
    if (closedManually) return;
    const rawMsg = (ev as unknown as { message?: unknown })?.message;
    const msg =
      typeof rawMsg === "string" && rawMsg.trim()
        ? rawMsg.trim()
        : "Terminal WebSocket connection failed";
    options.onError(msg, opened);
  };

  ws.onclose = (ev) => {
    clearTimer();
    if (closedManually) return;
    if (opened) {
      const trailing = decoder.decode();
      if (trailing) options.onData(trailing);
    }
    options.onClose?.({
      opened,
      exited,
      code: ev?.code,
      reason: ev?.reason,
    });
  };

  return {
    write(data: string) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(UTF8_ENCODER.encode(data));
      }
    },
    resize(cols: number, rows: number) {
      if (ws.readyState === WebSocket.OPEN) {
        const frame: TerminalClientFrameDto = { type: "resize", cols, rows };
        ws.send(JSON.stringify(frame));
      }
    },
    close() {
      closedManually = true;
      clearTimer();
      try {
        ws.close();
      } catch {
        // Ignore close error
      }
    },
    isActive() {
      return !closedManually && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
    },
  };
}

export interface AssemblyAiDictationTurn {
  transcript: string;
  endOfTurn: boolean;
  isFinalFormatted: boolean;
}

export interface AssemblyAiDictationOptions {
  token: string;
  sampleRate?: number;
  connectTimeoutMs?: number;
  onOpen: () => void;
  onTurn: (turn: AssemblyAiDictationTurn) => void;
  onError: (message: string) => void;
  onClose?: () => void;
}

export interface AssemblyAiDictationHandle {
  sendAudio: (pcmBytes: Uint8Array | ArrayBuffer) => void;
  close: (sendTerminate?: boolean) => void;
}

export function openAssemblyAiDictation(
  options: AssemblyAiDictationOptions,
): AssemblyAiDictationHandle {
  const sampleRate = options.sampleRate ?? 16_000;
  const timeoutMs = options.connectTimeoutMs ?? 10_000;
  const wsUrl = `wss://streaming.assemblyai.com/v3/ws?token=${encodeURIComponent(options.token)}&sample_rate=${sampleRate}&format_turns=true`;
  const ws = new WebSocket(wsUrl);
  let closedManually = false;

  let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    if (closedManually || ws.readyState === WebSocket.OPEN) return;
    closedManually = true;
    try {
      ws.close();
    } catch {}
    options.onError("Voice transcription connection timed out");
  }, timeoutMs);

  const clearTimer = () => {
    if (connectTimer) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  ws.onopen = () => {
    clearTimer();
    if (closedManually) {
      try {
        ws.close();
      } catch {}
      return;
    }
    options.onOpen();
  };

  ws.onmessage = (event) => {
    if (closedManually || typeof event.data !== "string") return;
    try {
      const msg = JSON.parse(event.data) as {
        type?: string;
        transcript?: string;
        end_of_turn?: boolean;
        turn_is_formatted?: boolean;
        error?: string;
      };
      if (msg.type === "Turn") {
        options.onTurn({
          transcript: msg.transcript || "",
          endOfTurn: Boolean(msg.end_of_turn),
          isFinalFormatted: Boolean(msg.end_of_turn && msg.turn_is_formatted),
        });
      } else if (msg.type === "error" && msg.error) {
        options.onError(msg.error);
      }
    } catch {
      // Ignore malformed WS frames
    }
  };

  ws.onerror = () => {
    clearTimer();
    if (closedManually) return;
    options.onError("Voice transcription connection failed");
  };

  ws.onclose = () => {
    clearTimer();
    if (closedManually) return;
    options.onClose?.();
  };

  return {
    sendAudio(pcmBytes) {
      if (!closedManually && ws.readyState === WebSocket.OPEN) {
        ws.send(pcmBytes as ArrayBuffer | Uint8Array<ArrayBuffer>);
      }
    },
    close(sendTerminate = true) {
      closedManually = true;
      clearTimer();
      try {
        if (sendTerminate && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "Terminate" }));
        }
        ws.close();
      } catch {
        // Ignore close error
      }
    },
  };
}

