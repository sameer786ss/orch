import type { UserEventDto } from "@orch/protocol";
import { EventSourceParserStream } from "eventsource-parser/stream";
import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema.d.ts";

export * from "@orch/protocol";
export type * from "./schema.d.ts";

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

export async function* streamSseJson<T>(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<T, void, unknown> {
  const reader = stream
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(new EventSourceParserStream())
    .getReader();

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  let completed = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      const data = value.data?.trim();
      if (!data || data === "heartbeat" || value.event === "heartbeat") {
        continue;
      }
      if (value.event === "error") {
        let parsedErr: unknown;
        try {
          parsedErr = JSON.parse(data);
        } catch {
          parsedErr = { error: data };
        }
        throw toOrchHttpError(500, parsedErr);
      }
      yield JSON.parse(data) as T;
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
    lastEventId?: string;
    signal?: AbortSignal;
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
  return streamSseJson<UserEventDto>(res.data, params.signal);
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
