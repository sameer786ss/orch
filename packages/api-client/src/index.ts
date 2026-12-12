import type {
  AttachmentRefDto,
  ChatSendRequestDto,
  UiStreamEventDto,
  UserEventDto,
} from "@orch/protocol";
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

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const data = value.data?.trim();
      if (!data || data === "heartbeat" || value.event === "heartbeat") {
        continue;
      }
      yield JSON.parse(data) as T;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

export async function streamChatEvents(
  client: OrchFetchClient,
  params: {
    method: "POST" | "GET";
    sessionId?: string;
    includeHistory?: boolean;
    body?: ChatSendRequestDto;
    signal?: AbortSignal;
  },
): Promise<AsyncGenerator<UiStreamEventDto, void, unknown>> {
  const headers = { Accept: "text/event-stream" };

  if (params.method === "POST") {
    const res = await client.POST("/v1/chat/stream", {
      body: params.body!,
      headers,
      parseAs: "stream",
      signal: params.signal,
    });
    if (!res.response.ok || !res.data) {
      throw toOrchHttpError(res.response.status, res.error);
    }
    return streamSseJson<UiStreamEventDto>(res.data, params.signal);
  }

  const res = await client.GET("/v1/chat/{id}/stream", {
    params: {
      path: { id: params.sessionId ?? "" },
      query:
        params.includeHistory !== undefined
          ? { includeHistory: params.includeHistory }
          : undefined,
    },
    headers,
    parseAs: "stream",
    signal: params.signal,
  });
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error);
  }
  return streamSseJson<UiStreamEventDto>(res.data, params.signal);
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

export async function uploadBinaryFile(
  client: OrchFetchClient,
  params: {
    workspaceUri: string;
    sessionId: string;
    name?: string;
    width?: number;
    height?: number;
    mime: string;
    body: Blob | ArrayBuffer | Uint8Array;
    signal?: AbortSignal;
  },
): Promise<AttachmentRefDto> {
  const res = await client.POST("/v1/uploads", {
    params: {
      query: {
        workspaceUri: params.workspaceUri,
        sessionId: params.sessionId,
        name: params.name,
        width: params.width,
        height: params.height,
      },
    },
    headers: {
      "Content-Type": params.mime,
    },
    body: params.body as unknown as string,
    bodySerializer: (b) => b as BodyInit,
    signal: params.signal,
  });
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error);
  }
  return res.data;
}

export async function downloadUploadBlob(
  client: OrchFetchClient,
  params: { workspaceUri: string; key: string; signal?: AbortSignal },
): Promise<Blob> {
  const res = await client.GET("/v1/uploads", {
    params: { query: { workspaceUri: params.workspaceUri, key: params.key } },
    parseAs: "blob",
    signal: params.signal,
  });
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error);
  }
  return res.data as unknown as Blob;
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
  return res.data as unknown as Blob;
}
