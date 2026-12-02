import { Channel, invoke } from "@tauri-apps/api/core";
import { createOrchClient, createQueryClient } from "@orch/api-client";
import { commands } from "./bindings";
import { GCP_FUNCTIONS_URL, IS_WEB } from "./env";

export type OrchTarget = "local" | "cloud";

let currentTarget: OrchTarget = IS_WEB ? "cloud" : "local";

export function getTransportTarget(): OrchTarget {
  return IS_WEB ? "cloud" : currentTarget;
}

export function setTransportTarget(target: OrchTarget): void {
  currentTarget = IS_WEB ? "cloud" : target;
}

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

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "object" && e !== null && "error" in e && typeof (e as { error: unknown }).error === "string") {
    return (e as { error: string }).error;
  }
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e);
  } catch {
    return "Something went wrong";
  }
}

function targetForRequest(pathWithQuery: string): OrchTarget {
  if (IS_WEB) return "cloud";
  const path = pathWithQuery.split("?")[0] ?? pathWithQuery;
  if (path === "/bootstrap" || path === "/budget" || path.startsWith("/composio") || path.startsWith("/transcribe") || path.startsWith("/auth")) {
    return "cloud";
  }
  return getTransportTarget();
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

async function cloudFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const retryClone = input instanceof Request && !(input.body instanceof ReadableStream) ? input.clone() : null;
  if (!webTokenGetter) {
    return globalThis.fetch(input, init);
  }
  const buildHeaders = async (forceRefresh: boolean): Promise<Headers> => {
    const tok = await webTokenGetter!(forceRefresh);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    }
    headers.set("Authorization", `Bearer ${tok}`);
    return headers;
  };

  let headers = await buildHeaders(false);
  let resp = await globalThis.fetch(input, { ...init, headers });
  if (resp.status === 401 && !(init?.body instanceof ReadableStream)) {
    headers = await buildHeaders(true);
    resp = await globalThis.fetch(retryClone ?? input, { ...init, headers });
  }
  return resp;
}

export async function transportFetch(pathWithQuery: string, init?: RequestInit): Promise<Response> {
  if (targetForRequest(pathWithQuery) === "cloud") {
    return cloudFetch(`${GCP_FUNCTIONS_URL}${pathWithQuery}`, init);
  }
  return localFetch(pathWithQuery, init);
}

const cloudClient = createOrchClient(cloudFetch, GCP_FUNCTIONS_URL);
const localClient = createOrchClient(localFetch, "");

function clientFor(path: string) {
  return targetForRequest(path) === "cloud" ? cloudClient.fetchClient : localClient.fetchClient;
}

export const orchApi = {
  GET: ((path: string, ...args: unknown[]) =>
    (clientFor(path).GET as (...a: unknown[]) => Promise<unknown>)(path, ...args)) as typeof cloudClient.fetchClient.GET,
  POST: ((path: string, ...args: unknown[]) =>
    (clientFor(path).POST as (...a: unknown[]) => Promise<unknown>)(path, ...args)) as typeof cloudClient.fetchClient.POST,
  PUT: ((path: string, ...args: unknown[]) =>
    (clientFor(path).PUT as (...a: unknown[]) => Promise<unknown>)(path, ...args)) as typeof cloudClient.fetchClient.PUT,
  PATCH: ((path: string, ...args: unknown[]) =>
    (clientFor(path).PATCH as (...a: unknown[]) => Promise<unknown>)(path, ...args)) as typeof cloudClient.fetchClient.PATCH,
  DELETE: ((path: string, ...args: unknown[]) =>
    (clientFor(path).DELETE as (...a: unknown[]) => Promise<unknown>)(path, ...args)) as typeof cloudClient.fetchClient.DELETE,
};

export const $api = cloudClient.queryApi;
export const queryClient = createQueryClient();

export interface SseStreamOptions {
  target?: OrchTarget;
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
  const target = IS_WEB ? "cloud" : (opts.target ?? targetForRequest(opts.path));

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
          let msg = `HTTP ${resp.status}`;
          try {
            const parsed = JSON.parse(text) as { error?: string };
            if (parsed.error) msg = parsed.error;
          } catch {
            if (text.trim()) msg = text.trim();
          }
          const fatal = resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429;
          opts.onError?.(msg, fatal);
          if (fatal) break;
          attempts += 1;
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
          const parsedId = Number.parseInt(id, 10);
          if (!Number.isNaN(parsedId)) cursor = Math.max(cursor, parsedId);
          try {
            const data = JSON.parse(raw) as Record<string, unknown>;
            if (data.type === "heartbeat") return;
            if (typeof data.seq === "number") cursor = Math.max(cursor, data.seq);
            opts.onEvent(name, data, id || null);
            if (data.type === "done") finished = true;
          } catch {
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
