import { Channel, invoke } from "@tauri-apps/api/core";
import { createOrchClient } from "@orch/api-client";
import { commands } from "./bindings";
import { GCP_FUNCTIONS_URL, IS_WEB } from "./env";
import { addSentryBreadcrumb, getSentryTraceHeaders } from "./sentry";

export type OrchTarget = "local" | "cloud";

type TokenGetter = (forceRefresh?: boolean) => Promise<string>;
let webTokenGetter: TokenGetter | null = null;

export function registerWebTokenGetter(getter: TokenGetter): void {
  webTokenGetter = getter;
}

export function newId(): string {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function extractMessageFromObject(obj: Record<string, unknown>, depth: number): string | null {
  if (depth >= 4) return null;
  const errField = obj.error;
  if (typeof errField === "string") {
    const cleaned = cleanErrorString(errField, depth + 1);
    if (cleaned) return cleaned;
  } else if (typeof errField === "object" && errField !== null && !Array.isArray(errField)) {
    const nested = extractMessageFromObject(errField as Record<string, unknown>, depth + 1);
    if (nested) return nested;
  }
  for (const key of ["message", "detail"] as const) {
    const val = obj[key];
    if (typeof val === "string") {
      const cleaned = cleanErrorString(val, depth + 1);
      if (cleaned) return cleaned;
    } else if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const nested = extractMessageFromObject(val as Record<string, unknown>, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function cleanErrorString(raw: string, depth: number): string | null {
  if (depth >= 4) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === "object" && parsed[0] !== null) {
        return extractMessageFromObject(parsed[0] as Record<string, unknown>, depth + 1);
      }
      if (typeof parsed === "object" && parsed !== null) {
        return extractMessageFromObject(parsed as Record<string, unknown>, depth + 1);
      }
      return null;
    } catch {
      return null;
    }
  }
  return trimmed;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) {
    return cleanErrorString(e.message, 0) ?? "Something went wrong";
  }
  if (typeof e === "object" && e !== null) {
    const extracted = extractMessageFromObject(e as Record<string, unknown>, 0);
    if (extracted) return extracted;
  }
  if (typeof e === "string") {
    return cleanErrorString(e, 0) ?? "Something went wrong";
  }
  return "Something went wrong";
}


function normalizeUrlAndHeaders(
  input: RequestInfo | URL,
  init?: RequestInit,
): { method: string; path: string; headers: Record<string, string>; body: BodyInit | null | undefined } {
  let method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  let path = rawUrl;
  try {
    const parsed = new URL(rawUrl, "http://orch.local");
    path = `${parsed.pathname}${parsed.search}`;
  } catch {
  }
  const headers: Record<string, string> = {};
  const addHeaders = (src?: HeadersInit) => {
    if (!src) return;
    new Headers(src).forEach((v, k) => {
      headers[k] = v;
    });
  };
  if (input instanceof Request) addHeaders(input.headers);
  addHeaders(init?.headers);
  return { method, path, headers, body: init?.body };
}

async function readBodyBytes(
  input: RequestInfo | URL,
  body: BodyInit | null | undefined,
): Promise<Uint8Array> {
  if (body != null) {
    if (body instanceof Uint8Array) return body;
    if (body instanceof ArrayBuffer) return new Uint8Array(body);
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    if (typeof body === "string") return new TextEncoder().encode(body);
    if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
    return new Uint8Array(await new Response(body).arrayBuffer());
  }
  if (input instanceof Request && input.body) {
    return new Uint8Array(await input.clone().arrayBuffer());
  }
  return new Uint8Array(0);
}

interface UnpackedMeta {
  status: number;
  headers: Record<string, string>;
}

function unpackFetchResponse(buffer: ArrayBuffer): Response {
  const view = new DataView(buffer);
  const metaLen = view.getUint32(0, true);
  const metaBytes = new Uint8Array(buffer, 4, metaLen);
  const meta = JSON.parse(new TextDecoder().decode(metaBytes)) as UnpackedMeta;
  const bodySlice = new Uint8Array(buffer, 4 + metaLen);
  const emptyBodyStatus = meta.status === 204 || meta.status === 205 || meta.status === 304;
  return new Response(emptyBodyStatus ? null : bodySlice, {
    status: meta.status,
    headers: meta.headers,
  });
}

async function localFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { method, path, headers, body } = normalizeUrlAndHeaders(input, init);
  const traceHeaders = getSentryTraceHeaders();
  for (const [k, v] of Object.entries(traceHeaders)) {
    if (!headers[k]) headers[k] = v;
  }
  const bytes = await readBodyBytes(input, body);
  const rawCopy = new Uint8Array(bytes.byteLength);
  rawCopy.set(bytes);
  const buffer = await invoke<ArrayBuffer>("orch_fetch", rawCopy.buffer, {
    headers: {
      "x-orch-target": "local",
      "x-orch-method": method,
      "x-orch-path": encodeURIComponent(path),
      "x-orch-headers": encodeURIComponent(JSON.stringify(headers)),
    },
  });
  return unpackFetchResponse(buffer);
}

async function readReplayableBody(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  method: string,
): Promise<BodyInit | null | undefined> {
  if (method === "GET" || method === "HEAD") return undefined;
  if (init?.body !== undefined) {
    if (typeof ReadableStream !== "undefined" && init.body instanceof ReadableStream) {
      return new Response(init.body).arrayBuffer();
    }
    return init.body;
  }
  if (input instanceof Request && input.body !== null) {
    return input.arrayBuffer();
  }
  return undefined;
}

async function cloudFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const body = await readReplayableBody(input, init, method);

  const restInit: RequestInit = init ? { ...init } : {};
  delete restInit.headers;
  delete restInit.body;

  const buildHeaders = async (forceRefresh: boolean): Promise<Headers> => {
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    }
    if (webTokenGetter) {
      const tok = await webTokenGetter(forceRefresh);
      headers.set("Authorization", `Bearer ${tok}`);
    }
    return headers;
  };

  const makeInit = (headers: Headers): RequestInit => {
    const reqInit: RequestInit = {
      ...restInit,
      method,
      headers,
      signal,
    };
    if (body !== undefined) reqInit.body = body;
    return reqInit;
  };

  let resp = await globalThis.fetch(url, makeInit(await buildHeaders(false)));
  if (resp.status === 401 && webTokenGetter) {
    resp = await globalThis.fetch(url, makeInit(await buildHeaders(true)));
  }
  return resp;
}

export const cloudApi = createOrchClient(cloudFetch, GCP_FUNCTIONS_URL);
export const publicCloudApi = createOrchClient(
  (input, init) => globalThis.fetch(input, init),
  GCP_FUNCTIONS_URL,
);
export const localApi = createOrchClient(localFetch, "");

export function apiFor(target: OrchTarget) {
  return IS_WEB || target === "cloud" ? cloudApi : localApi;
}

export function transportFetch(
  target: OrchTarget,
  pathWithQuery: string,
  init?: RequestInit,
): Promise<Response> {
  if (IS_WEB || target === "cloud") {
    return cloudFetch(`${GCP_FUNCTIONS_URL}${pathWithQuery}`, init);
  }
  return localFetch(pathWithQuery, init);
}

export interface SseStreamOptions {
  target: OrchTarget;
  path: string;
  streamKey: string;
  afterSeq?: number;
  onEvent: (eventName: string, data: unknown, id?: string | null) => void;
  onError?: (message: string, fatal: boolean) => void;
  onClose?: () => void;
}

type DesktopStreamMessage =
  | { kind: "event"; event: string; id?: string | null; data: unknown }
  | { kind: "error"; message: string; fatal?: boolean }
  | { kind: "closed" };

export function openSseStream(opts: SseStreamOptions): () => void {
  const target: OrchTarget = IS_WEB ? "cloud" : opts.target;

  if (!IS_WEB && target === "local") {
    let cancelled = false;
    const channel = new Channel<DesktopStreamMessage>();
    channel.onmessage = (msg) => {
      if (cancelled) return;
      if (msg.kind === "event") {
        opts.onEvent(msg.event, msg.data, msg.id);
      } else if (msg.kind === "error") {
        opts.onError?.(msg.message, Boolean(msg.fatal));
      } else if (msg.kind === "closed") {
        opts.onClose?.();
      }
    };
    void invoke("orch_stream", {
      target: "local",
      path: opts.path,
      streamKey: opts.streamKey,
      afterSeq: opts.afterSeq ?? null,
      onEvent: channel,
    }).catch((err) => {
      if (!cancelled) {
        opts.onError?.(errorMessage(err), true);
        opts.onClose?.();
      }
    });
    return () => {
      if (cancelled) return;
      cancelled = true;
      void commands.orchStreamStop(opts.streamKey).catch(() => {});
    };
  }

  const controller = new AbortController();
  const isSession = opts.path.includes("/sessions/") && opts.path.includes("/stream");

  void (async () => {
    let cursor = opts.afterSeq ?? 0;
    let attempts = 0;

    while (!controller.signal.aborted) {
      try {
        const tok = webTokenGetter ? await webTokenGetter(attempts > 0) : "";
        const headers: Record<string, string> = {
          Accept: "text/event-stream",
          ...getSentryTraceHeaders(),
        };
        if (tok) headers.Authorization = `Bearer ${tok}`;
        if (cursor > 0) headers["Last-Event-ID"] = String(cursor);

        const resp = await globalThis.fetch(`${GCP_FUNCTIONS_URL}${opts.path}`, {
          method: "GET",
          headers,
          signal: controller.signal,
        });

        if (resp.status === 401 && attempts < 2) {
          attempts += 1;
          continue;
        }
        if (!resp.ok || !resp.body) {
          const text = await resp.text().catch(() => "");
          const msg = cleanErrorString(text, 0) ?? `Request failed (${resp.status})`;
          const fatal = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
          opts.onError?.(msg, fatal);
          if (fatal) break;
          attempts += 1;
          addSentryBreadcrumb(
            "sse.stream",
            "SSE stream HTTP retry",
            { streamKey: opts.streamKey, status: resp.status, attempt: attempts },
            "warning",
          );
          if (isSession && attempts > 6) break;
          await new Promise((r) => setTimeout(r, Math.min(500 * attempts, 4000)));
          continue;
        }

        attempts = 0;
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let eventName = "message";
        let eventId = "";
        let dataLines: string[] = [];
        let finished = false;

        const dispatch = () => {
          if (dataLines.length === 0) {
            eventName = "message";
            eventId = "";
            return;
          }
          const raw = dataLines.join("\n").trim();
          const name = eventName;
          const id = eventId;
          eventName = "message";
          eventId = "";
          dataLines = [];
          if (!raw || name === "heartbeat") return;
          try {
            const data = JSON.parse(raw) as Record<string, unknown>;
            if (data.type === "heartbeat") return;
            opts.onEvent(name, data, id || null);
            const parsedId = Number.parseInt(id, 10);
            if (!Number.isNaN(parsedId)) cursor = Math.max(cursor, parsedId);
            if (typeof data.seq === "number") cursor = Math.max(cursor, data.seq);
            if (typeof data.lastSeq === "number") cursor = Math.max(cursor, data.lastSeq);
            if (data.type === "done") finished = true;
          } catch (err) {
            opts.onError?.(err instanceof Error ? err.message : "Failed to decode stream event", false);
          }
        };

        while (!controller.signal.aborted && !finished) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
            if (line === "") {
              dispatch();
              if (finished) break;
            } else if (line.startsWith(":")) {
              continue;
            } else if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("id:")) {
              eventId = line.slice(3).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
        }
        if (finished) break;
      } catch (err) {
        if (controller.signal.aborted) break;
        attempts += 1;
        if (isSession && attempts > 6) {
          opts.onError?.(errorMessage(err), true);
          break;
        }
        await new Promise((r) => setTimeout(r, Math.min(400 * attempts, 4000)));
      }
    }
    if (!controller.signal.aborted) {
      opts.onClose?.();
    }
  })();

  return () => {
    controller.abort();
  };
}
