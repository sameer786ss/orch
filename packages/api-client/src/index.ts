import type { ChatSendRequestDto, UiStreamEventDto, UserEventDto } from "@orch/protocol";
import { EventSourceParserStream } from "eventsource-parser/stream";
import createClient, { type Middleware } from "openapi-fetch";
import type { paths } from "./schema.d.ts";

export * from "@orch/protocol";
export type * from "./schema.d.ts";

export interface OrchClientOptions {
  baseUrl: string;
  getToken: () => Promise<string | null> | string | null;
  fetch?: typeof globalThis.fetch;
}

export type OrchFetchClient = ReturnType<typeof createOrchClient>;

export function createOrchClient(options: OrchClientOptions) {
  const cleanBase = options.baseUrl.replace(/\/+$/, "");
  const client = createClient<paths>({
    baseUrl: cleanBase,
    fetch: options.fetch,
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

function formatHttpError(status: number, errorBody: unknown): string {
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

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const data = value.data?.trim();
      if (!data || data === "heartbeat" || value.event === "heartbeat") {
        continue;
      }
      try {
        yield JSON.parse(data) as T;
      } catch {
        // Ignore non-JSON keepalive frames
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

export async function streamChatEvents(
  options: OrchClientOptions & {
    method: "POST" | "GET";
    sessionId?: string;
    body?: ChatSendRequestDto;
    signal?: AbortSignal;
  },
): Promise<AsyncGenerator<UiStreamEventDto, void, unknown>> {
  const client = createOrchClient(options);
  const headers = { Accept: "text/event-stream" };

  if (options.method === "POST") {
    const res = await client.POST("/v1/chat/stream", {
      body: options.body!,
      headers,
      parseAs: "stream",
      signal: options.signal,
    });
    if (!res.response.ok || !res.data) {
      throw new Error(formatHttpError(res.response.status, res.error));
    }
    return streamSseJson<UiStreamEventDto>(res.data, options.signal);
  }

  const res = await client.GET("/v1/chat/{id}/stream", {
    params: { path: { id: options.sessionId ?? "" } },
    headers,
    parseAs: "stream",
    signal: options.signal,
  });
  if (!res.response.ok || !res.data) {
    throw new Error(formatHttpError(res.response.status, res.error));
  }
  return streamSseJson<UiStreamEventDto>(res.data, options.signal);
}

export async function streamUserEvents(
  options: OrchClientOptions & { workspaceUri?: string; signal?: AbortSignal },
): Promise<AsyncGenerator<UserEventDto, void, unknown>> {
  const client = createOrchClient(options);
  const res = await client.GET("/v1/events", {
    params: options.workspaceUri ? { query: { workspaceUri: options.workspaceUri } } : undefined,
    headers: { Accept: "text/event-stream" },
    parseAs: "stream",
    signal: options.signal,
  });
  if (!res.response.ok || !res.data) {
    throw new Error(`Event stream failed (HTTP ${res.response.status})`);
  }
  return streamSseJson<UserEventDto>(res.data, options.signal);
}
