import {
  createOrchClient,
  streamChatEvents,
  streamUserEvents,
  type ChatSendRequestDto,
  type UiStreamEventDto,
  type UserEventDto,
} from "@orch/api-client";
import { CLOUD_API_URL, IS_WEB } from "./env";

export type OrchTarget = "local" | "cloud";

type TokenGetter = () => Promise<string | null> | string | null;

let tokenGetter: TokenGetter = () => null;

export function registerWebTokenGetter(getter: TokenGetter): void {
  tokenGetter = getter;
}

export async function getActiveToken(): Promise<string | null> {
  if (!IS_WEB && window.orchDesktop) {
    const tokens = await window.orchDesktop.getAuthState();
    if (tokens && tokens.expiresAt - Date.now() < 60_000) {
      const refreshed = await window.orchDesktop.refreshAuth().catch(() => null);
      return refreshed?.idToken ?? tokens.idToken;
    }
    return tokens?.idToken ?? null;
  }
  return tokenGetter();
}

export function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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

export const cloudApi = createOrchClient({
  baseUrl: CLOUD_API_URL,
  getToken: getActiveToken,
});

export const publicCloudApi = createOrchClient({
  baseUrl: CLOUD_API_URL,
  getToken: () => null,
});

let cachedLocalClient: {
  key: string;
  client: ReturnType<typeof createOrchClient>;
} | null = null;

export async function getTargetTransport(target: OrchTarget): Promise<{
  baseUrl: string;
  getToken: TokenGetter;
}> {
  if (!IS_WEB && target === "local") {
    const desktop = window.orchDesktop;
    if (!desktop) {
      throw new Error("Desktop bridge unavailable");
    }
    const cfg = await desktop.getLocalServerConfig();
    return {
      baseUrl: cfg.baseUrl,
      getToken: () => cfg.token,
    };
  }
  return {
    baseUrl: CLOUD_API_URL,
    getToken: getActiveToken,
  };
}

export async function getTargetClient(target: OrchTarget) {
  if (IS_WEB || target === "cloud") {
    return cloudApi;
  }
  const desktop = window.orchDesktop;
  if (!desktop) {
    throw new Error("Desktop bridge unavailable");
  }
  const cfg = await desktop.getLocalServerConfig();
  const key = `${cfg.baseUrl}|${cfg.token}`;
  if (!cachedLocalClient || cachedLocalClient.key !== key) {
    cachedLocalClient = {
      key,
      client: createOrchClient({
        baseUrl: cfg.baseUrl,
        getToken: () => cfg.token,
      }),
    };
  }
  return cachedLocalClient.client;
}

export async function authorizedFetch(
  target: OrchTarget,
  apiPath: string,
  init?: RequestInit,
): Promise<Response> {
  const transport = await getTargetTransport(target);
  const token = await transport.getToken();
  const headers = new Headers(init?.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return fetch(`${transport.baseUrl}${apiPath}`, { ...init, headers });
}

export async function streamChat(
  target: OrchTarget,
  req: ChatSendRequestDto,
  onEvent: (ev: UiStreamEventDto) => void,
  signal?: AbortSignal,
): Promise<void> {
  const transport = await getTargetTransport(target);
  const gen = await streamChatEvents({
    baseUrl: transport.baseUrl,
    getToken: transport.getToken,
    method: "POST",
    body: req,
    signal,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
}

export async function attachSessionStream(
  target: OrchTarget,
  sessionId: string,
  onEvent: (ev: UiStreamEventDto) => void,
  signal?: AbortSignal,
): Promise<void> {
  const transport = await getTargetTransport(target);
  const gen = await streamChatEvents({
    baseUrl: transport.baseUrl,
    getToken: transport.getToken,
    method: "GET",
    sessionId,
    signal,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
}

export async function subscribeUserEvents(
  target: OrchTarget,
  workspaceUri: string | undefined,
  onEvent: (ev: UserEventDto) => void,
  signal?: AbortSignal,
): Promise<void> {
  const transport = await getTargetTransport(target);
  const gen = await streamUserEvents({
    baseUrl: transport.baseUrl,
    getToken: transport.getToken,
    workspaceUri,
    signal,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
}
