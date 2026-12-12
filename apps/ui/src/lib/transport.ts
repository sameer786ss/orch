import {
  createOrchClient,
  streamChatEvents,
  streamUserEvents,
  type ChatSendRequestDto,
  type OrchFetchClient,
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
  baseUrl: string;
  client: OrchFetchClient;
} | null = null;

export async function getTargetBaseUrl(target: OrchTarget): Promise<string> {
  if (IS_WEB || target === "cloud") {
    return CLOUD_API_URL;
  }
  const desktop = window.orchDesktop;
  if (!desktop) {
    throw new Error("Desktop bridge unavailable");
  }
  const cfg = await desktop.getLocalServerConfig();
  return cfg.baseUrl;
}

export async function getTargetClient(target: OrchTarget): Promise<OrchFetchClient> {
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
      baseUrl: cfg.baseUrl,
      client: createOrchClient({
        baseUrl: cfg.baseUrl,
        getToken: () => cfg.token,
      }),
    };
  }
  return cachedLocalClient.client;
}

export async function streamChat(
  target: OrchTarget,
  req: ChatSendRequestDto,
  onEvent: (ev: UiStreamEventDto) => void,
  signal?: AbortSignal,
): Promise<void> {
  const client = await getTargetClient(target);
  const gen = await streamChatEvents(client, {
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
  includeHistory = true,
): Promise<void> {
  const client = await getTargetClient(target);
  const gen = await streamChatEvents(client, {
    method: "GET",
    sessionId,
    includeHistory,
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
  lastEventId?: string,
): Promise<void> {
  const client = await getTargetClient(target);
  const gen = await streamUserEvents(client, {
    workspaceUri,
    lastEventId,
    signal,
  });
  for await (const ev of gen) {
    onEvent(ev);
  }
}
