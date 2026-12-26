import { EventSourceParserStream } from "eventsource-parser/stream";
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

function createUtf8DecoderStream(): TransformStream<Uint8Array, string> {
  if (typeof TextDecoderStream !== "undefined") {
    return new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>;
  }
  const decoder = new TextDecoder();
  return new TransformStream<Uint8Array, string>({
    transform(chunk, controller) {
      const text = decoder.decode(chunk, { stream: true });
      if (text) controller.enqueue(text);
    },
    flush(controller) {
      const rest = decoder.decode();
      if (rest) controller.enqueue(rest);
    },
  });
}

export async function* streamSseJson<T>(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  signal?: AbortSignal,
): AsyncGenerator<T, void, unknown> {
  const reader = stream
    .pipeThrough(createUtf8DecoderStream())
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
