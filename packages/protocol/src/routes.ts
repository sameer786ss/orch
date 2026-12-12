import { createRoute, z } from "@hono/zod-openapi";
import {
  AndroidReleaseSchema,
  ApiErrorSchema,
  AttachmentRefSchema,
  AuthExchangeRequestSchema,
  AuthHandoffRequestSchema,
  AuthHandoffResponseSchema,
  AuthRefreshRequestSchema,
  AuthTokensResponseSchema,
  AuthUserSchema,
  BootstrapResponseSchema,
  BudgetStatusSchema,
  ChatActionResponseSchema,
  ChatSendRequestSchema,
  ChatSessionActionRequestSchema,
  ComposioConnectRequestSchema,
  ComposioConnectResponseSchema,
  ComposioExecuteRequestSchema,
  ComposioExecuteResponseSchema,
  ComposioSearchRequestSchema,
  ComposioSearchResponseSchema,
  ComposioToolkitsResponseSchema,
  CreateProjectRequestSchema,
  FileContentResponseSchema,
  FileDiffDocumentSchema,
  FileListResponseSchema,
  FileSearchResponseSchema,
  HealthResponseSchema,
  OkResponseSchema,
  ProjectSchema,
  SessionHistoryResponseSchema,
  SessionPageResponseSchema,
  SessionSummarySchema,
  UiStreamEventSchema,
  UpdateSessionModelRequestSchema,
  UserEventSchema,
  UtilityTitleRequestSchema,
  UtilityTitleResponseSchema,
  WebSearchArgsSchema,
  WebSearchResponseSchema,
  WsTicketRequestSchema,
  WsTicketResponseSchema,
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

export const androidReleaseRoute = createRoute({
  operationId: "latestAndroidRelease",
  method: "get",
  path: "/v1/releases/android",
  security: [],
  tags: ["System"],
  responses: {
    200: {
      description: "Latest published Android APK release metadata",
      content: { "application/json": { schema: AndroidReleaseSchema } },
    },
    404: jsonError,
    502: jsonError,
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
      description: "Firebase ID and refresh tokens",
      content: { "application/json": { schema: AuthTokensResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const authRefreshRoute = createRoute({
  operationId: "refreshAuth",
  method: "post",
  path: "/v1/auth/refresh",
  security: [],
  tags: ["Auth"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: AuthRefreshRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Refreshed tokens",
      content: { "application/json": { schema: AuthTokensResponseSchema } },
    },
    401: jsonError,
  },
});

export const authAbandonRoute = createRoute({
  operationId: "abandonAuth",
  method: "post",
  path: "/v1/auth/abandon",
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
      description: "Models, limits, monthly budget, and cloud projects",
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

export const listProjectsRoute = createRoute({
  operationId: "listProjects",
  method: "get",
  path: "/v1/projects",
  tags: ["Projects"],
  responses: {
    200: {
      description: "User projects",
      content: { "application/json": { schema: z.array(ProjectSchema) } },
    },
    401: jsonError,
  },
});

export const createProjectRoute = createRoute({
  operationId: "createProject",
  method: "post",
  path: "/v1/projects",
  tags: ["Projects"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: CreateProjectRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Created or reused project",
      content: { "application/json": { schema: ProjectSchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const deleteProjectRoute = createRoute({
  operationId: "deleteProject",
  method: "delete",
  path: "/v1/projects/{id}",
  tags: ["Projects"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: "Project deleted",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const warmProjectRoute = createRoute({
  operationId: "warmProject",
  method: "post",
  path: "/v1/projects/{id}/warm",
  tags: ["Projects"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    202: {
      description: "Sandbox warm requested",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const listSessionsRoute = createRoute({
  operationId: "listSessions",
  method: "get",
  path: "/v1/sessions",
  tags: ["Sessions"],
  request: {
    query: z.object({
      workspaceUri: z.string().optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
      cursor: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Paginated session summaries",
      content: { "application/json": { schema: SessionPageResponseSchema } },
    },
    401: jsonError,
  },
});

export const sessionHistoryRoute = createRoute({
  operationId: "sessionHistory",
  method: "get",
  path: "/v1/sessions/{id}/history",
  tags: ["Sessions"],
  request: {
    params: z.object({ id: z.string() }),
    query: z.object({
      limit: z.coerce.number().int().min(1).max(1000).optional(),
      before: z.coerce.number().int().optional(),
    }),
  },
  responses: {
    200: {
      description: "Server-reduced conversation history",
      content: { "application/json": { schema: SessionHistoryResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const sessionDiffRoute = createRoute({
  operationId: "sessionDiff",
  method: "get",
  path: "/v1/sessions/{id}/diffs/{toolCallId}",
  tags: ["Sessions"],
  request: {
    params: z.object({ id: z.string(), toolCallId: z.string() }),
  },
  responses: {
    200: {
      description: "Parsed structured file diff for a tool call",
      content: { "application/json": { schema: FileDiffDocumentSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const updateSessionModelRoute = createRoute({
  operationId: "updateSessionModel",
  method: "patch",
  path: "/v1/sessions/{id}/model",
  tags: ["Sessions"],
  request: {
    params: z.object({ id: z.string() }),
    body: {
      required: true,
      content: { "application/json": { schema: UpdateSessionModelRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Updated session summary",
      content: { "application/json": { schema: SessionSummarySchema } },
    },
    400: jsonError,
    401: jsonError,
    404: jsonError,
  },
});

export const deleteSessionRoute = createRoute({
  operationId: "deleteSession",
  method: "delete",
  path: "/v1/sessions/{id}",
  tags: ["Sessions"],
  request: {
    params: z.object({ id: z.string() }),
  },
  responses: {
    200: {
      description: "Session deleted",
      content: { "application/json": { schema: OkResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const chatSendRoute = createRoute({
  operationId: "sendChat",
  method: "post",
  path: "/v1/chat/send",
  tags: ["Chat"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ChatSendRequestSchema } },
    },
  },
  responses: {
    202: {
      description: "Prompt accepted",
      content: { "application/json": { schema: ChatActionResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
    429: jsonError,
  },
});

export const chatStreamPostRoute = createRoute({
  operationId: "streamChatView",
  method: "post",
  path: "/v1/chat/stream",
  tags: ["Chat"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ChatSendRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "SSE stream of normalized UiStreamEvent JSON frames",
      content: {
        "text/event-stream": { schema: UiStreamEventSchema },
      },
    },
    400: jsonError,
    401: jsonError,
    429: jsonError,
  },
});

export const chatStreamGetRoute = createRoute({
  operationId: "attachChatViewStream",
  method: "get",
  path: "/v1/chat/{id}/stream",
  tags: ["Chat"],
  request: {
    params: z.object({ id: z.string() }),
    query: z.object({
      includeHistory: z.coerce.boolean().optional(),
    }),
  },
  responses: {
    200: {
      description: "Attach to live SSE stream of normalized UiStreamEvent frames",
      content: {
        "text/event-stream": { schema: UiStreamEventSchema },
      },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const chatAbortRoute = createRoute({
  operationId: "abortChat",
  method: "post",
  path: "/v1/chat/abort",
  tags: ["Chat"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ChatSessionActionRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Abort requested",
      content: { "application/json": { schema: ChatActionResponseSchema } },
    },
    401: jsonError,
  },
});

export const chatCompactRoute = createRoute({
  operationId: "compactChat",
  method: "post",
  path: "/v1/chat/compact",
  tags: ["Chat"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ChatSessionActionRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Compaction completed",
      content: { "application/json": { schema: ChatActionResponseSchema } },
    },
    401: jsonError,
    404: jsonError,
  },
});

export const uploadFileRoute = createRoute({
  operationId: "uploadFile",
  method: "post",
  path: "/v1/uploads",
  tags: ["Uploads"],
  request: {
    query: z.object({
      workspaceUri: z.string(),
      sessionId: z.string().min(1),
      name: z.string().optional(),
      width: z.coerce.number().int().positive().optional(),
      height: z.coerce.number().int().positive().optional(),
    }),
    body: {
      required: true,
      content: {
        "application/octet-stream": {
          schema: z.string().openapi({ format: "binary" }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Stored upload metadata",
      content: { "application/json": { schema: AttachmentRefSchema } },
    },
    400: jsonError,
    401: jsonError,
    413: jsonError,
  },
});

export const downloadUploadRoute = createRoute({
  operationId: "downloadUpload",
  method: "get",
  path: "/v1/uploads",
  tags: ["Uploads"],
  request: {
    query: z.object({
      workspaceUri: z.string(),
      key: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: "Raw binary uploaded file bytes",
      content: {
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

export const webSearchRoute = createRoute({
  operationId: "webSearch",
  method: "post",
  path: "/v1/tools/web-search",
  tags: ["Tools"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: WebSearchArgsSchema } },
    },
  },
  responses: {
    200: {
      description: "Tavily web search results",
      content: { "application/json": { schema: WebSearchResponseSchema } },
    },
    400: jsonError,
    401: jsonError,
  },
});

export const composioToolkitsRoute = createRoute({
  operationId: "composioToolkits",
  method: "get",
  path: "/v1/composio/toolkits",
  tags: ["Composio"],
  responses: {
    200: {
      description: "Available toolkits and connection state",
      content: { "application/json": { schema: ComposioToolkitsResponseSchema } },
    },
    401: jsonError,
  },
});

export const composioSearchRoute = createRoute({
  operationId: "composioSearch",
  method: "post",
  path: "/v1/composio/search",
  tags: ["Composio"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ComposioSearchRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Matching Composio tools",
      content: { "application/json": { schema: ComposioSearchResponseSchema } },
    },
    401: jsonError,
  },
});

export const composioExecuteRoute = createRoute({
  operationId: "composioExecute",
  method: "post",
  path: "/v1/composio/execute",
  tags: ["Composio"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: ComposioExecuteRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Composio tool execution response",
      content: { "application/json": { schema: ComposioExecuteResponseSchema } },
    },
    401: jsonError,
  },
});

export const composioConnectRoute = createRoute({
  operationId: "composioConnect",
  method: "post",
  path: "/v1/composio/connect",
  tags: ["Composio"],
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
  path: "/v1/composio/connections/{id}",
  tags: ["Composio"],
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

export const utilityTitleRoute = createRoute({
  operationId: "utilityTitle",
  method: "post",
  path: "/v1/utility/title",
  tags: ["Utility"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: UtilityTitleRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Generated short session title",
      content: { "application/json": { schema: UtilityTitleResponseSchema } },
    },
    401: jsonError,
  },
});

export const wsTicketRoute = createRoute({
  operationId: "createWsTicket",
  method: "post",
  path: "/v1/ws/ticket",
  tags: ["WebSocket"],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: WsTicketRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "Single-use short-lived WebSocket authentication ticket",
      content: { "application/json": { schema: WsTicketResponseSchema } },
    },
    400: jsonError,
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
        "application/json": { schema: z.record(z.string(), z.unknown()) },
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
  androidReleaseRoute,
  authHandoffRoute,
  authExchangeRoute,
  authRefreshRoute,
  authAbandonRoute,
  authMeRoute,
  bootstrapRoute,
  budgetRoute,
  listProjectsRoute,
  createProjectRoute,
  deleteProjectRoute,
  warmProjectRoute,
  listSessionsRoute,
  sessionHistoryRoute,
  sessionDiffRoute,
  updateSessionModelRoute,
  deleteSessionRoute,
  chatSendRoute,
  chatStreamPostRoute,
  chatStreamGetRoute,
  chatAbortRoute,
  chatCompactRoute,
  uploadFileRoute,
  downloadUploadRoute,
  listFilesRoute,
  readFileContentRoute,
  searchFilesRoute,
  eventsStreamRoute,
  webSearchRoute,
  composioToolkitsRoute,
  composioSearchRoute,
  composioExecuteRoute,
  composioConnectRoute,
  composioDisconnectRoute,
  utilityTitleRoute,
  wsTicketRoute,
  gatewayChatCompletionsRoute,
] as const;
