import { createRoute, z } from "@hono/zod-openapi";
import {
  ApiErrorSchema,
  AuthExchangeRequestSchema,
  AuthExchangeResponseSchema,
  AuthHandoffRequestSchema,
  AuthHandoffResponseSchema,
  AuthSessionResponseSchema,
  AuthUserSchema,
  BootstrapResponseSchema,
  BudgetStatusSchema,
  ComposioConnectRequestSchema,
  ComposioConnectResponseSchema,
  ComposioExecuteResponseSchema,
  ComposioMetaExecuteRequestSchema,
  ComposioMetaToolsResponseSchema,
  ComposioToolkitsResponseSchema,
  CreateThreadRequestSchema,
  FileContentResponseSchema,
  FileListResponseSchema,
  FileSearchResponseSchema,
  GatewayChatCompletionsRequestSchema,
  HealthResponseSchema,
  InteractionSchema,
  OkResponseSchema,
  PushRegisterRequestSchema,
  RegisterWorkspaceRequestSchema,
  RespondInteractionRequestSchema,
  SendPromptRequestSchema,
  StartRunResponseSchema,
  SteerRunRequestSchema,
  ThreadSnapshotResponseSchema,
  ThreadSummarySchema,
  ToolPolicySchema,
  TranscribeTokenResponseSchema,
  UpdateThreadRequestSchema,
  UserEventSchema,
  WebSearchArgsSchema,
  WebSearchResponseSchema,
  WorkspaceRefSchema,
} from "./schemas.ts";

const jsonError = {
  description: "API error",
  content: { "application/json": { schema: ApiErrorSchema } },
};

export const healthRoute = createRoute({
  operationId: "health",
  method: "get",
  path: "/health",
  security: [],
  tags: ["System"],
  responses: {
    200: {
      description: "Service health status",
      content: { "application/json": { schema: HealthResponseSchema } },
    },
  },
});

export const authHandoffRoute = createRoute({
  operationId: "createAuthHandoff",
  method: "post",
  path: "/v1/auth/handoff",
  tags: ["Auth"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: AuthHandoffRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "One-time PKCE authorization code",
      content: { "application/json": { schema: AuthHandoffResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    403: jsonError,
    409: jsonError,
  },
});

export const authExchangeRoute = createRoute({
  operationId: "exchangeAuth",
  method: "post",
  path: "/v1/auth/exchange",
  security: [],
  tags: ["Auth"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: AuthExchangeRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Firebase custom token for native sign-in",
      content: { "application/json": { schema: AuthExchangeResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const authSessionRoute = createRoute({
  operationId: "createAuthSession",
  method: "post",
  path: "/v1/auth/session",
  tags: ["Auth"],
  responses: {
    200: {
      description: "Web HttpOnly Firebase session cookie created",
      content: { "application/json": { schema: AuthSessionResponseSchema } },
    },
    401: jsonError,
    403: jsonError,
    409: jsonError,
  },
});

export const authLogoutRoute = createRoute({
  operationId: "logoutAuth",
  method: "post",
  path: "/v1/auth/logout",
  security: [],
  tags: ["Auth"],
  responses: {
    200: {
      description: "Web session cleared",
      content: { "application/json": { schema: OkResponseSchema } },
    },
  },
});

export const authAbandonRoute = createRoute({
  operationId: "abandonAuth",
  method: "post",
  path: "/v1/auth/abandon",
  security: [],
  tags: ["Auth"],
  responses: {
    200: {
      description: "Abandoned unverified Firebase account cleaned up",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
  },
});

export const authMeRoute = createRoute({
  operationId: "authMe",
  method: "get",
  path: "/v1/auth/me",
  tags: ["Auth"],
  responses: {
    200: {
      description: "Authenticated user profile",
      content: { "application/json": { schema: AuthUserSchema } },
    },
    401: jsonError,
  },
});

export const bootstrapRoute = createRoute({
  operationId: "bootstrap",
  method: "get",
  path: "/v1/bootstrap",
  tags: ["System"],
  responses: {
    200: {
      description: "Models, limits, monthly budget, threads, workspaces, and Web Push key",
      content: { "application/json": { schema: BootstrapResponseSchema } },
    },
    401: jsonError,
    403: jsonError,
  },
});

export const budgetRoute = createRoute({
  operationId: "budget",
  method: "get",
  path: "/v1/budget",
  tags: ["System"],
  responses: {
    200: {
      description: "Monthly usage budget status",
      content: { "application/json": { schema: BudgetStatusSchema } },
    },
    401: jsonError,
  },
});

export const listWorkspacesRoute = createRoute({
  operationId: "listWorkspaces",
  method: "get",
  path: "/v1/workspaces",
  tags: ["Workspaces"],
  responses: {
    200: {
      description: "Known user workspaces",
      content: { "application/json": { schema: z.array(WorkspaceRefSchema) } },
    },
    401: jsonError,
  },
});

export const registerWorkspaceRoute = createRoute({
  operationId: "registerWorkspace",
  method: "post",
  path: "/v1/workspaces",
  tags: ["Workspaces"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: RegisterWorkspaceRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Registered or reused workspace",
      content: { "application/json": { schema: WorkspaceRefSchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const warmWorkspaceRoute = createRoute({
  operationId: "warmWorkspace",
  method: "post",
  path: "/v1/workspaces/warm",
  tags: ["Workspaces"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: z.object({ workspaceUri: z.string() }) } },
    },
  },
  responses: {
    202: {
      description: "Workspace sandbox warm requested",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const deleteWorkspaceRoute = createRoute({
  operationId: "deleteWorkspace",
  method: "delete",
  path: "/v1/workspaces",
  tags: ["Workspaces"],
  request: {
    query: z.object({
      workspaceUri: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: "Workspace, associated threads, policies, and cloud sandbox deleted",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const listThreadsRoute = createRoute({
  operationId: "listThreads",
  method: "get",
  path: "/v1/threads",
  tags: ["Threads"],
  responses: {
    200: {
      description: "User threads ordered by updatedAt desc",
      content: { "application/json": { schema: z.array(ThreadSummarySchema) } },
    },
    401: jsonError,
  },
});

export const createThreadRoute = createRoute({
  operationId: "createThread",
  method: "post",
  path: "/v1/threads",
  tags: ["Threads"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CreateThreadRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Created thread",
      content: { "application/json": { schema: ThreadSummarySchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const getThreadRoute = createRoute({
  operationId: "getThread",
  method: "get",
  path: "/v1/threads/{id}",
  tags: ["Threads"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: "Canonical thread snapshot with live active run blocks and pending interactions",
      content: { "application/json": { schema: ThreadSnapshotResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const updateThreadRoute = createRoute({
  operationId: "updateThread",
  method: "patch",
  path: "/v1/threads/{id}",
  tags: ["Threads"],
  request: {
    params: z.object({ id: z.string() }),
    body: {
      required: true,
      content: { "application/json": { schema: UpdateThreadRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Updated thread",
      content: { "application/json": { schema: ThreadSummarySchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const deleteThreadRoute = createRoute({
  operationId: "deleteThread",
  method: "delete",
  path: "/v1/threads/{id}",
  tags: ["Threads"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: "Thread deleted",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const startRunRoute = createRoute({
  operationId: "startRun",
  method: "post",
  path: "/v1/threads/{id}/runs",
  tags: ["Runs"],
  request: {
    params: z.object({ id: z.string() }),
    body: {
      required: true,
      content: { "application/json": { schema: SendPromptRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Run started",
      content: { "application/json": { schema: StartRunResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
    429: jsonError,
  },
});

export const steerRunRoute = createRoute({
  operationId: "steerRun",
  method: "post",
  path: "/v1/threads/{id}/steer",
  tags: ["Runs"],
  request: {
    params: z.object({ id: z.string() }),
    body: {
      required: true,
      content: { "application/json": { schema: SteerRunRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Steering message queued",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const cancelRunRoute = createRoute({
  operationId: "cancelRun",
  method: "post",
  path: "/v1/runs/{id}/cancel",
  tags: ["Runs"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: "Run cancelled",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const respondInteractionRoute = createRoute({
  operationId: "respondInteraction",
  method: "post",
  path: "/v1/interactions/{id}/respond",
  tags: ["Interactions"],
  request: {
    params: z.object({ id: z.string() }),
    body: {
      required: true,
      content: { "application/json": { schema: RespondInteractionRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Interaction resolved",
      content: { "application/json": { schema: InteractionSchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const listToolPoliciesRoute = createRoute({
  operationId: "listToolPolicies",
  method: "get",
  path: "/v1/policies",
  tags: ["Interactions"],
  responses: {
    200: {
      description: "Saved run_command approval policies",
      content: { "application/json": { schema: z.array(ToolPolicySchema) } },
    },
    401: jsonError,
  },
});

export const deleteToolPolicyRoute = createRoute({
  operationId: "deleteToolPolicy",
  method: "delete",
  path: "/v1/policies/{id}",
  tags: ["Interactions"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: "Tool policy deleted",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const listFilesRoute = createRoute({
  operationId: "listFiles",
  method: "get",
  path: "/v1/files",
  tags: ["Files"],
  request: {
    query: z.object({
      workspaceUri: z.string(),
      dir: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Directory listing",
      content: { "application/json": { schema: FileListResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const readFileContentRoute = createRoute({
  operationId: "readFileContent",
  method: "get",
  path: "/v1/files/content",
  tags: ["Files"],
  request: {
    query: z.object({
      workspaceUri: z.string(),
      path: z.string(),
      raw: z.coerce.boolean().optional(),
    }),
  },
  responses: {
    200: {
      description: "File text metadata payload or raw binary stream when raw=true",
      content: {
        "application/json": { schema: FileContentResponseSchema },
        "application/octet-stream": {
          schema: z.string().openapi({ format: "binary" }),
        },
      },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const searchFilesRoute = createRoute({
  operationId: "searchFiles",
  method: "get",
  path: "/v1/files/search",
  tags: ["Files"],
  request: {
    query: z.object({
      workspaceUri: z.string(),
      query: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: "File path & content search results",
      content: { "application/json": { schema: FileSearchResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const eventsStreamRoute = createRoute({
  operationId: "streamUserEvents",
  method: "get",
  path: "/v1/events",
  tags: ["Events"],
  request: {
    query: z.object({
      workspaceUri: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "User-scoped SSE event stream",
      content: {
        "text/event-stream": { schema: UserEventSchema },
      },
    },
    401: jsonError,
  },
});

export const pushRegisterRoute = createRoute({
  operationId: "registerPushEndpoint",
  method: "post",
  path: "/v1/push/register",
  tags: ["Push"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: PushRegisterRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Registered Android FCM token or Web Push subscription",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const transcribeTokenRoute = createRoute({
  operationId: "createTranscribeToken",
  method: "post",
  path: "/v1/gateway/transcribe/token",
  tags: ["Gateway"],
  responses: {
    200: {
      description: "Short-lived AssemblyAI streaming token",
      content: { "application/json": { schema: TranscribeTokenResponseSchema } },
    },
    401: jsonError,
    502: jsonError,
  },
});

export const webSearchRoute = createRoute({
  operationId: "webSearch",
  method: "post",
  path: "/v1/gateway/web-search",
  tags: ["Gateway"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: WebSearchArgsSchema } },
    },
  },
  responses: {
    200: {
      description: "Tavily basic web search results (max 5 URLs)",
      content: { "application/json": { schema: WebSearchResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const composioToolkitsRoute = createRoute({
  operationId: "composioToolkits",
  method: "get",
  path: "/v1/gateway/composio/toolkits",
  tags: ["Gateway"],
  responses: {
    200: {
      description: "Available toolkits and connection state",
      content: { "application/json": { schema: ComposioToolkitsResponseSchema } },
    },
    401: jsonError,
  },
});

export const composioMetaToolsRoute = createRoute({
  operationId: "composioMetaTools",
  method: "post",
  path: "/v1/gateway/composio/meta-tools",
  tags: ["Gateway"],
  responses: {
    200: {
      description: "Composio Tool Router session and native meta-tools",
      content: { "application/json": { schema: ComposioMetaToolsResponseSchema } },
    },
    401: jsonError,
  },
});

export const composioMetaExecuteRoute = createRoute({
  operationId: "composioMetaExecute",
  method: "post",
  path: "/v1/gateway/composio/meta-execute",
  tags: ["Gateway"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ComposioMetaExecuteRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Composio meta-tool execution response",
      content: { "application/json": { schema: ComposioExecuteResponseSchema } },
    },
    401: jsonError,
  },
});

export const composioConnectRoute = createRoute({
  operationId: "composioConnect",
  method: "post",
  path: "/v1/gateway/composio/connect",
  tags: ["Gateway"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ComposioConnectRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Composio OAuth link response",
      content: { "application/json": { schema: ComposioConnectResponseSchema } },
    },
    401: jsonError,
  },
});

export const composioDisconnectRoute = createRoute({
  operationId: "composioDisconnect",
  method: "delete",
  path: "/v1/gateway/composio/connections/{id}",
  tags: ["Gateway"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: "Connection revoked",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
  },
});

export const gatewayChatCompletionsRoute = createRoute({
  operationId: "gatewayChatCompletions",
  method: "post",
  path: "/v1/gateway/chat/completions",
  tags: ["Gateway"],
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: GatewayChatCompletionsRequestSchema },
      },
    },
  },
  responses: {
    200: {
      description: "OpenAI-compatible chat completion JSON or SSE stream",
      content: {
        "application/json": { schema: z.record(z.string(), z.unknown()) },
        "text/event-stream": { schema: z.string() },
      },
    },
    400: jsonError,
    401: jsonError,
    429: jsonError,
    502: jsonError,
  },
});

export const ALL_OPENAPI_ROUTES = [
  healthRoute,
  authHandoffRoute,
  authExchangeRoute,
  authSessionRoute,
  authLogoutRoute,
  authAbandonRoute,
  authMeRoute,
  bootstrapRoute,
  budgetRoute,
  listWorkspacesRoute,
  registerWorkspaceRoute,
  warmWorkspaceRoute,
  deleteWorkspaceRoute,
  listThreadsRoute,
  createThreadRoute,
  getThreadRoute,
  updateThreadRoute,
  deleteThreadRoute,
  startRunRoute,
  steerRunRoute,
  cancelRunRoute,
  respondInteractionRoute,
  listToolPoliciesRoute,
  deleteToolPolicyRoute,
  listFilesRoute,
  readFileContentRoute,
  searchFilesRoute,
  eventsStreamRoute,
  pushRegisterRoute,
  transcribeTokenRoute,
  webSearchRoute,
  composioToolkitsRoute,
  composioMetaToolsRoute,
  composioMetaExecuteRoute,
  composioConnectRoute,
  composioDisconnectRoute,
  gatewayChatCompletionsRoute,
] as const;
