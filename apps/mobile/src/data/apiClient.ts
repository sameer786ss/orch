import {
  createOrchClient,
  streamUserEvents,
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

export class ApiHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiHttpError';
    this.status = status;
  }
}

export type TokenProvider = (forceRefresh?: boolean) => Promise<string | null>;

let activeTokenProvider: TokenProvider | null = null;

export function setApiTokenProvider(provider: TokenProvider | null): void {
  activeTokenProvider = provider;
}

export function getApiBaseUrl(): string {
  return getClientConstants().defaultCloudApiUrl;
}

export function createAuthorizedFetch(): typeof fetch {
  return async (input, init) => {
    const provider = activeTokenProvider;
    const headers = new Headers(init?.headers ?? {});
    if (provider && !headers.has('Authorization')) {
      const token = await provider(false);
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
    }

    const res = await fetch(input, { ...init, headers });
    if (res.status === 401 && provider && !init?.signal?.aborted) {
      const refreshed = await provider(true);
      if (refreshed) {
        const retryHeaders = new Headers(init?.headers ?? {});
        retryHeaders.set('Authorization', `Bearer ${refreshed}`);
        return fetch(input, { ...init, headers: retryHeaders });
      }
    }
    return res;
  };
}

let cachedClient: OrchFetchClient | null = null;

export function getOrchClient(): OrchFetchClient {
  if (!cachedClient) {
    cachedClient = createOrchClient({
      baseUrl: getApiBaseUrl(),
      getToken: () => (activeTokenProvider ? activeTokenProvider(false) : null),
      fetch: createAuthorizedFetch(),
    });
  }
  return cachedClient;
}

function assertOk<T>(result: { data?: T; error?: unknown; response: Response }): T {
  if (result.error !== undefined || !result.response.ok) {
    const errObj = result.error as { message?: string; error?: string } | undefined;
    const msg =
      errObj?.message ||
      errObj?.error ||
      `Request failed (${result.response.status})`;
    throw new ApiHttpError(result.response.status, msg);
  }
  return result.data as T;
}

export const orchApi = {
  async exchangeAuthCode(
    code: string,
    codeVerifier: string,
  ): Promise<AuthExchangeResponseDto> {
    const res = await fetch(`${getApiBaseUrl()}/v1/auth/exchange`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, codeVerifier }),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg =
        (typeof parsed?.message === 'string' && parsed.message) ||
        (typeof parsed?.error === 'string' && parsed.error) ||
        `Auth exchange failed (${res.status})`;
      throw new ApiHttpError(res.status, msg);
    }
    return parsed as unknown as AuthExchangeResponseDto;
  },

  async abandonAuth(codeVerifier: string): Promise<void> {
    await fetch(`${getApiBaseUrl()}/v1/auth/abandon`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codeVerifier }),
    }).catch(() => {});
  },

  async getMe(): Promise<AuthUserDto> {
    return assertOk(await getOrchClient().GET('/v1/auth/me'));
  },

  async logoutAccount(): Promise<void> {
    assertOk(await getOrchClient().POST('/v1/auth/logout'));
  },

  async bootstrap(): Promise<BootstrapResponseDto> {
    return assertOk(await getOrchClient().GET('/v1/bootstrap'));
  },

  async getBudget(): Promise<BudgetStatusDto> {
    return assertOk(await getOrchClient().GET('/v1/budget'));
  },

  async registerPushToken(fcmToken: string): Promise<void> {
    assertOk(
      await getOrchClient().POST('/v1/push/register', {
        body: { fcmToken, platform: 'android_fcm' },
      }),
    );
  },

  async createThread(
    body: components['schemas']['CreateThreadRequest'],
  ): Promise<ThreadSummaryDto> {
    const res = assertOk(await getOrchClient().POST('/v1/threads', { body }));
    return (res as unknown as { thread?: ThreadSummaryDto }).thread ?? (res as unknown as ThreadSummaryDto);
  },

  async getThread(id: string): Promise<ThreadSnapshotResponseDto> {
    return assertOk(
      await getOrchClient().GET('/v1/threads/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async updateThread(
    id: string,
    body: components['schemas']['UpdateThreadRequest'],
  ): Promise<ThreadSummaryDto> {
    const res = assertOk(
      await getOrchClient().PATCH('/v1/threads/{id}', {
        params: { path: { id } },
        body,
      }),
    );
    return (res as unknown as { thread?: ThreadSummaryDto }).thread ?? (res as unknown as ThreadSummaryDto);
  },

  async deleteThread(id: string): Promise<void> {
    assertOk(
      await getOrchClient().DELETE('/v1/threads/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async startRun(
    id: string,
    body: components['schemas']['SendPromptRequest'],
  ): Promise<StartRunResponseDto> {
    return assertOk(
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
    assertOk(
      await getOrchClient().POST('/v1/threads/{id}/steer', {
        params: { path: { id } },
        body,
      }),
    );
  },

  async cancelRun(id: string): Promise<void> {
    assertOk(
      await getOrchClient().POST('/v1/runs/{id}/cancel', {
        params: { path: { id } },
      }),
    );
  },

  async respondInteraction(
    id: string,
    body: components['schemas']['RespondInteractionRequest'],
  ): Promise<void> {
    assertOk(
      await getOrchClient().POST('/v1/interactions/{id}/respond', {
        params: { path: { id } },
        body,
      }),
    );
  },

  async listWorkspaces(): Promise<WorkspaceRefDto[]> {
    return assertOk(await getOrchClient().GET('/v1/workspaces'));
  },

  async createWorkspace(
    body: components['schemas']['RegisterWorkspaceRequest'],
  ): Promise<WorkspaceRefDto> {
    return assertOk(await getOrchClient().POST('/v1/workspaces', { body }));
  },

  async deleteWorkspace(workspaceUri: string): Promise<void> {
    assertOk(
      await getOrchClient().DELETE('/v1/workspaces', {
        params: { query: { workspaceUri } },
      }),
    );
  },

  async warmWorkspace(workspaceUri: string): Promise<void> {
    assertOk(
      await getOrchClient().POST('/v1/workspaces/warm', {
        body: { workspaceUri },
      }),
    );
  },

  async listFiles(workspaceUri: string, dir?: string): Promise<FileListResponseDto> {
    return assertOk(
      await getOrchClient().GET('/v1/files', {
        params: { query: dir ? { workspaceUri, dir } : { workspaceUri } },
      }),
    );
  },

  async searchFiles(
    workspaceUri: string,
    query: string,
  ): Promise<FileSearchResponseDto> {
    return assertOk(
      await getOrchClient().GET('/v1/files/search', {
        params: { query: { workspaceUri, query } },
      }),
    );
  },

  async getFileContent(
    workspaceUri: string,
    path: string,
  ): Promise<FileContentResponseDto> {
    return assertOk(
      await getOrchClient().GET('/v1/files/content', {
        params: { query: { workspaceUri, path } },
      }),
    );
  },

  async listPolicies(): Promise<ToolPolicyDto[]> {
    return assertOk(await getOrchClient().GET('/v1/policies'));
  },

  async deletePolicy(id: string): Promise<void> {
    assertOk(
      await getOrchClient().DELETE('/v1/policies/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async listComposioToolkits(): Promise<ComposioToolkitDto[]> {
    const data = assertOk(await getOrchClient().GET('/v1/gateway/composio/toolkits'));
    return data.toolkits;
  },

  async connectComposioToolkit(
    toolkit: string,
    callbackUrl: string,
  ): Promise<components['schemas']['ComposioConnectResponse']> {
    return assertOk(
      await getOrchClient().POST('/v1/gateway/composio/connect', {
        body: { toolkit, callbackUrl },
      }),
    );
  },

  async disconnectComposioConnection(id: string): Promise<void> {
    assertOk(
      await getOrchClient().DELETE('/v1/gateway/composio/connections/{id}', {
        params: { path: { id } },
      }),
    );
  },

  async getTranscribeToken(): Promise<TranscribeTokenResponseDto> {
    return assertOk(await getOrchClient().POST('/v1/gateway/transcribe/token'));
  },

  async subscribeEvents(
    onEvent: (event: UserEventDto) => void,
    signal: AbortSignal,
    lastEventId?: string | null,
  ): Promise<void> {
    const gen = await streamUserEvents(getOrchClient(), {
      lastEventId: lastEventId ?? undefined,
      signal,
    });
    for await (const event of gen) {
      onEvent(event);
    }
  },
};

export function isAbortError(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'AbortError' || err.message.toLowerCase().includes('aborted'))
  );
}
