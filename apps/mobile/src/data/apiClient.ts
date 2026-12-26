import { fetch as expoFetch } from 'expo/fetch';
import {
  OrchHttpError,
  createOrchClient,
  toOrchHttpError,
  type AuthExchangeResponseDto,
  type AuthUserDto,
  type BootstrapResponseDto,
  type BudgetStatusDto,
  type ComposioToolkitDto,
  type FileContentResponseDto,
  type FileListResponseDto,
  type FileSearchResponseDto,
  type OrchFetchClient,
  type StartRunResponseDto,
  type ThreadSnapshotResponseDto,
  type ThreadSummaryDto,
  type ToolPolicyDto,
  type TranscribeTokenResponseDto,
  type UserEventDto,
  type WorkspaceRefDto,
  type components,
} from '@orch/api-client';
import { getClientConstants } from '@orch/api-client/pure';

export { OrchHttpError };

export type TokenProvider = (forceRefresh?: boolean) => Promise<string | null>;

let activeTokenProvider: TokenProvider | null = null;
let inflightRefresh: Promise<string | null> | null = null;

export function setApiTokenProvider(provider: TokenProvider | null): void {
  activeTokenProvider = provider;
  inflightRefresh = null;
}

export function getApiBaseUrl(): string {
  return getClientConstants().defaultCloudApiUrl.replace(/\/+$/, '');
}

export async function getAccessToken(forceRefresh = false): Promise<string | null> {
  const provider = activeTokenProvider;
  if (!provider) return null;
  if (!forceRefresh) {
    return provider(false);
  }
  if (!inflightRefresh) {
    inflightRefresh = provider(true).finally(() => {
      inflightRefresh = null;
    });
  }
  return inflightRefresh;
}

export function getRawFileContentUrl(workspaceUri: string, path: string): string {
  return `${getApiBaseUrl()}/v1/files/content?workspaceUri=${encodeURIComponent(workspaceUri)}&path=${encodeURIComponent(path)}&raw=true`;
}

function createAuthorizedFetch(
  baseFetch: typeof fetch = expoFetch as unknown as typeof fetch,
): typeof fetch {
  return async (input, init) => {
    const headers = new Headers(
      input instanceof Request ? input.headers : init?.headers,
    );
    if (!headers.has('Authorization')) {
      const token = await getAccessToken(false);
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    const retryClone = input instanceof Request ? input.clone() : null;
    const firstReq =
      input instanceof Request ? new Request(input, { headers }) : input;
    const firstInit = input instanceof Request ? init : { ...init, headers };
    const res = await baseFetch(firstReq, firstInit);

    if (res.status === 401 && activeTokenProvider && !init?.signal?.aborted) {
      const refreshed = await getAccessToken(true);
      if (refreshed) {
        const retryHeaders = new Headers(
          retryClone ? retryClone.headers : headers,
        );
        retryHeaders.set('Authorization', `Bearer ${refreshed}`);
        const retryReq = retryClone
          ? new Request(retryClone, { headers: retryHeaders })
          : input;
        const retryInit = retryClone ? init : { ...init, headers: retryHeaders };
        return baseFetch(retryReq, retryInit);
      }
    }
    return res;
  };
}

let cachedClient: OrchFetchClient | null = null;

function getOrchClient(): OrchFetchClient {
  if (!cachedClient) {
    cachedClient = createOrchClient({
      baseUrl: getApiBaseUrl(),
      getToken: () => null,
      fetch: createAuthorizedFetch(),
    });
  }
  return cachedClient;
}

function unwrap<T>(result: {
  data?: T;
  error?: unknown;
  response: Response;
}): T {
  if (result.error !== undefined || !result.response.ok) {
    throw toOrchHttpError(result.response.status, result.error);
  }
  return result.data as T;
}

async function parseErrorBody(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

function dispatchSseBlock(
  rawBlock: string,
  onEvent: (event: UserEventDto) => void,
  onSseId?: (id: string) => void,
): void {
  if (!rawBlock.trim()) return;
  let eventName = '';
  const dataLines: string[] = [];

  for (const line of rawBlock.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon >= 0 ? line.slice(0, colon) : line;
    const rawValue = colon >= 0 ? line.slice(colon + 1) : '';
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;

    if (field === 'event') {
      eventName = value.trim();
    } else if (field === 'data') {
      dataLines.push(value);
    } else if (field === 'id') {
      const cleanId = value.trim();
      if (cleanId && !cleanId.includes('\0')) {
        onSseId?.(cleanId);
      }
    }
  }

  const data = dataLines.join('\n').trim();
  if (!data || data === 'heartbeat' || eventName === 'heartbeat') {
    return;
  }
  if (eventName === 'error') {
    let parsedErr: unknown;
    try {
      parsedErr = JSON.parse(data);
    } catch {
      parsedErr = { error: data };
    }
    const status =
      typeof (parsedErr as { status?: unknown })?.status === 'number'
        ? (parsedErr as { status: number }).status
        : 500;
    throw toOrchHttpError(status, parsedErr);
  }
  try {
    const parsed = JSON.parse(data) as UserEventDto;
    if (parsed && typeof parsed === 'object' && 'type' in parsed) {
      onEvent(parsed);
    }
  } catch {
    // Ignore non-JSON proxy comments/keepalive payloads
  }
}

export const orchApi = {
  async exchangeAuthCode(
    code: string,
    codeVerifier: string,
  ): Promise<AuthExchangeResponseDto> {
    const res = await expoFetch(`${getApiBaseUrl()}/v1/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, codeVerifier }),
    });
    const body = await parseErrorBody(res as unknown as Response);
    if (!res.ok) {
      throw toOrchHttpError(res.status, body);
    }
    return body as AuthExchangeResponseDto;
  },

  async getMe(): Promise<AuthUserDto> {
    return unwrap(await getOrchClient().GET('/v1/auth/me'));
  },

  async bootstrap(): Promise<BootstrapResponseDto> {
    return unwrap(await getOrchClient().GET('/v1/bootstrap'));
  },

  async getBudget(): Promise<BudgetStatusDto> {
    return unwrap(await getOrchClient().GET('/v1/budget'));
  },

  async registerPushToken(fcmToken: string): Promise<void> {
    unwrap(
      await getOrchClient().POST('/v1/push/register', {
        body: { fcmToken, platform: 'android_fcm' },
      }),
    );
  },

  async createThread(
    body: components['schemas']['CreateThreadRequest'],
  ): Promise<ThreadSummaryDto> {
    return unwrap(await getOrchClient().POST('/v1/threads', { body }));
  },

  async getThread(id: string): Promise<ThreadSnapshotResponseDto> {
    return unwrap(
      await getOrchClient().GET('/v1/threads/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async updateThread(
    id: string,
    body: components['schemas']['UpdateThreadRequest'],
  ): Promise<ThreadSummaryDto> {
    return unwrap(
      await getOrchClient().PATCH('/v1/threads/{id}', {
        params: { path: { id } },
        body,
      }),
    );
  },

  async deleteThread(id: string): Promise<void> {
    unwrap(
      await getOrchClient().DELETE('/v1/threads/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async startRun(
    id: string,
    body: components['schemas']['SendPromptRequest'],
  ): Promise<StartRunResponseDto> {
    return unwrap(
      await getOrchClient().POST('/v1/threads/{id}/runs', {
        params: { path: { id } },
        body,
      }),
    );
  },

  async steerThread(
    id: string,
    body: components['schemas']['SteerRunRequest'],
  ): Promise<void> {
    unwrap(
      await getOrchClient().POST('/v1/threads/{id}/steer', {
        params: { path: { id } },
        body,
      }),
    );
  },

  async cancelRun(id: string): Promise<void> {
    unwrap(
      await getOrchClient().POST('/v1/runs/{id}/cancel', {
        params: { path: { id } },
      }),
    );
  },

  async respondInteraction(
    id: string,
    body: components['schemas']['RespondInteractionRequest'],
  ): Promise<void> {
    unwrap(
      await getOrchClient().POST('/v1/interactions/{id}/respond', {
        params: { path: { id } },
        body,
      }),
    );
  },

  async listWorkspaces(): Promise<WorkspaceRefDto[]> {
    return unwrap(await getOrchClient().GET('/v1/workspaces'));
  },

  async createWorkspace(
    body: components['schemas']['RegisterWorkspaceRequest'],
  ): Promise<WorkspaceRefDto> {
    return unwrap(await getOrchClient().POST('/v1/workspaces', { body }));
  },

  async deleteWorkspace(workspaceUri: string): Promise<void> {
    unwrap(
      await getOrchClient().DELETE('/v1/workspaces', {
        params: { query: { workspaceUri } },
      }),
    );
  },

  async warmWorkspace(workspaceUri: string): Promise<void> {
    unwrap(
      await getOrchClient().POST('/v1/workspaces/warm', {
        body: { workspaceUri },
      }),
    );
  },

  async listFiles(
    workspaceUri: string,
    dir?: string,
  ): Promise<FileListResponseDto> {
    return unwrap(
      await getOrchClient().GET('/v1/files', {
        params: { query: dir ? { workspaceUri, dir } : { workspaceUri } },
      }),
    );
  },

  async searchFiles(
    workspaceUri: string,
    query: string,
  ): Promise<FileSearchResponseDto> {
    return unwrap(
      await getOrchClient().GET('/v1/files/search', {
        params: { query: { workspaceUri, query } },
      }),
    );
  },

  async getFileContent(
    workspaceUri: string,
    path: string,
  ): Promise<FileContentResponseDto> {
    return unwrap(
      await getOrchClient().GET('/v1/files/content', {
        params: { query: { workspaceUri, path } },
      }),
    );
  },

  async listPolicies(): Promise<ToolPolicyDto[]> {
    return unwrap(await getOrchClient().GET('/v1/policies'));
  },

  async deletePolicy(id: string): Promise<void> {
    unwrap(
      await getOrchClient().DELETE('/v1/policies/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async listComposioToolkits(): Promise<ComposioToolkitDto[]> {
    const data = unwrap(
      await getOrchClient().GET('/v1/gateway/composio/toolkits'),
    );
    return data.toolkits;
  },

  async connectComposioToolkit(
    toolkit: string,
    callbackUrl: string,
  ): Promise<components['schemas']['ComposioConnectResponse']> {
    return unwrap(
      await getOrchClient().POST('/v1/gateway/composio/connect', {
        body: { toolkit, callbackUrl },
      }),
    );
  },

  async disconnectComposioConnection(id: string): Promise<void> {
    unwrap(
      await getOrchClient().DELETE('/v1/gateway/composio/connections/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async getTranscribeToken(): Promise<TranscribeTokenResponseDto> {
    return unwrap(await getOrchClient().POST('/v1/gateway/transcribe/token'));
  },

  async subscribeEvents(
    onEvent: (event: UserEventDto) => void,
    signal: AbortSignal,
    lastEventId?: string | null,
    onSseId?: (id: string) => void,
  ): Promise<void> {
    const url = `${getApiBaseUrl()}/v1/events`;
    const openStream = async (forceRefresh: boolean) => {
      const token = await getAccessToken(forceRefresh);
      const headers: Record<string, string> = { Accept: 'text/event-stream' };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (lastEventId) headers['Last-Event-ID'] = lastEventId;
      return expoFetch(url, { headers, signal });
    };

    let res = await openStream(false);
    if (res.status === 401 && activeTokenProvider && !signal.aborted) {
      res = await openStream(true);
    }

    if (!res.ok) {
      const errBody = await parseErrorBody(res as unknown as Response);
      throw toOrchHttpError(res.status, errBody);
    }
    if (!res.body) {
      throw new OrchHttpError(500, 'STREAM_UNAVAILABLE', 'Event stream body unavailable');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const onAbort = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    let completed = false;
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done) {
          completed = true;
          break;
        }
        if (value) {
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          let sepIdx = buffer.indexOf('\n\n');
          while (sepIdx >= 0) {
            const block = buffer.slice(0, sepIdx);
            buffer = buffer.slice(sepIdx + 2);
            dispatchSseBlock(block, onEvent, onSseId);
            sepIdx = buffer.indexOf('\n\n');
          }
        }
      }
      buffer += decoder.decode().replace(/\r\n/g, '\n');
      if (buffer.trim()) {
        dispatchSseBlock(buffer, onEvent, onSseId);
      }
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (!completed) {
        void reader.cancel().catch(() => undefined);
      }
      reader.releaseLock();
    }
  },
};

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.message.toLowerCase().includes('aborted'))
  );
}
