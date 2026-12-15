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
  ComposioExecuteRequestSchema,
  ComposioExecuteResponseSchema,
  ComposioSearchRequestSchema,
  ComposioSearchResponseSchema,
  ComposioToolkitsResponseSchema,
  CreateProjectRequestSchema,
  FileContentResponseSchema,
  FileListResponseSchema,
  FileSearchResponseSchema,
  HealthResponseSchema,
  OkResponseSchema,
  ProjectSchema,
  TranscribeTokenResponseSchema,
  UserEventSchema,
  WebSearchArgsSchema,
  WebSearchResponseSchema,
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

export const transcribeTokenRoute = createRoute({
  operationId: "createTranscribeToken",
  method: "post",
  path: "/v1/transcribe/token",
  tags: ["Voice"],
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
  authHandoffRoute,
  authExchangeRoute,
  authSessionRoute,
  authLogoutRoute,
  authAbandonRoute,
  authMeRoute,
  bootstrapRoute,
  budgetRoute,
  listProjectsRoute,
  createProjectRoute,
  deleteProjectRoute,
  warmProjectRoute,
  listFilesRoute,
  readFileContentRoute,
  searchFilesRoute,
  eventsStreamRoute,
  transcribeTokenRoute,
  webSearchRoute,
  composioToolkitsRoute,
  composioSearchRoute,
  composioExecuteRoute,
  composioConnectRoute,
  composioDisconnectRoute,
  gatewayChatCompletionsRoute,
] as const;
