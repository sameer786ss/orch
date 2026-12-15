import { OpenAPIHono } from "@hono/zod-openapi";
import { MASTRA_RESOURCE_ID_KEY } from "@mastra/core/request-context";
import { MastraServer, type HonoApp } from "@mastra/hono";
import {
  CLOUD_SCRATCH_WORKSPACE,
  ERROR_CODES,
  LOCAL_SCRATCH_WORKSPACE,
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  RASTER_EXTENSIONS,
  STREAM_KEEPALIVE_SECS,
  toModelOptionDtos,
  type AuthUserDto,
  type BudgetStatusDto,
  type ComposioConnectResponseSchema,
  type ComposioExecuteResponseSchema,
  type ComposioToolDto,
  type ComposioToolkitDto,
  type CreateProjectRequestDto,
  type DirEntryDto,
  type FileContentResponseDto,
  type FileSearchMatchDto,
  type ProjectDto,
  type TranscribeTokenResponseDto,
  type WebSearchArgsDto,
  type WebSearchResponseDto,
} from "@orch/protocol";
import { buildOpenApiDocument } from "@orch/protocol/openapi";
import {
  authMeRoute,
  bootstrapRoute,
  budgetRoute,
  composioConnectRoute,
  composioDisconnectRoute,
  composioExecuteRoute,
  composioSearchRoute,
  composioToolkitsRoute,
  createProjectRoute,
  deleteProjectRoute,
  eventsStreamRoute,
  healthRoute,
  listFilesRoute,
  listProjectsRoute,
  readFileContentRoute,
  searchFilesRoute,
  transcribeTokenRoute,
  warmProjectRoute,
  webSearchRoute,
} from "@orch/protocol/routes";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { pinoLogger } from "hono-pino";
import { streamSSE } from "hono/streaming";
import type pino from "pino";
import type { z } from "zod";
import { OrchError } from "../errors.ts";
import type { OrchRuntime } from "../mastra/runtime.ts";
import {
  normalizeMastraEventsResponse,
  normalizeMastraMessagesResponse,
  normalizeMastraSessionStateResponse,
} from "./mastra-normalize.ts";

export interface OrchAppBindings {
  Variables: {
    user: AuthUserDto;
  };
}

export type ComposioExecuteResult = z.infer<typeof ComposioExecuteResponseSchema>;
export type ComposioConnectResult = z.infer<typeof ComposioConnectResponseSchema>;

export interface OrchAppIntegrations {
  webSearch(args: WebSearchArgsDto, signal?: AbortSignal): Promise<WebSearchResponseDto>;
  listToolkits(userId: string): Promise<ComposioToolkitDto[]>;
  searchTools(
    userId: string,
    query: string,
    toolkit?: string,
    limit?: number,
    signal?: AbortSignal,
  ): Promise<ComposioToolDto[]>;
  executeTool(
    userId: string,
    slug: string,
    args?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<ComposioExecuteResult>;
  connectToolkit(
    userId: string,
    toolkit: string,
    callbackUrl?: string,
  ): Promise<ComposioConnectResult>;
  disconnectConnection(userId: string, id: string): Promise<void>;
  createTranscribeToken?(userId: string): Promise<TranscribeTokenResponseDto>;
}

export interface OrchAppWorkspaceService {
  createProject(
    userId: string,
    body: CreateProjectRequestDto,
  ): Promise<{ id: string; name: string; workspaceUri: string; repoUrl?: string | null }>;
  warmProject?(userId: string, project: ProjectDto): Promise<void>;
  listFiles(
    userId: string,
    workspaceUri: string,
    dir?: string,
  ): Promise<{ entries: DirEntryDto[]; truncated: boolean }>;
  readFileContent(
    userId: string,
    workspaceUri: string,
    filePath: string,
  ): Promise<FileContentResponseDto>;
  readFileBytes(
    userId: string,
    workspaceUri: string,
    filePath: string,
  ): Promise<{ bytes: Buffer; mime: string }>;
  searchFiles(
    userId: string,
    workspaceUri: string,
    query: string,
  ): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }>;
}

export interface OrchAppDeps {
  runtime: OrchRuntime;
  pino?: pino.Logger;
  workspace: OrchAppWorkspaceService;
  integrations: OrchAppIntegrations;
  allowedOrigins: readonly string[];
  isDraining: () => boolean;
  authenticate: (c: Context<OrchAppBindings>) => Promise<AuthUserDto | null>;
  isPublicPath?: (path: string) => boolean;
  onUnhandledError?: (err: unknown, context?: string) => void;
  getBudget: (userId: string) => Promise<BudgetStatusDto>;
  onUserEventsSubscribe?: (userId: string, workspaceUri?: string) => () => void;
  mountPublicRoutes?: (app: OpenAPIHono<OrchAppBindings>) => void;
  mountAuthedRoutes?: (app: OpenAPIHono<OrchAppBindings>) => void;
}

function isScratchWorkspace(workspaceUri: string): boolean {
  return (
    workspaceUri === CLOUD_SCRATCH_WORKSPACE ||
    workspaceUri === LOCAL_SCRATCH_WORKSPACE
  );
}

function createSseResponse(
  c: Context<OrchAppBindings>,
  setup: (
    writeEvent: (event: string, data: unknown, id?: string) => void,
    finish: () => void,
  ) => {
    unsubscribe: () => void;
    onReady?: () => Promise<void>;
  },
  onReadyError?: (err: unknown) => void,
) {
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    let finished = false;
    let resolveDone: (() => void) | null = null;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    let writeQueue = Promise.resolve();

    const writeEvent = (event: string, data: unknown, id?: string) => {
      if (finished || stream.aborted || stream.closed) return;
      const payload = typeof data === "string" ? data : JSON.stringify(data);
      writeQueue = writeQueue
        .then(() =>
          stream.aborted || stream.closed
            ? undefined
            : stream.writeSSE({
                ...(id ? { id } : {}),
                event,
                data: payload,
              }),
        )
        .catch(() => undefined);
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      resolveDone?.();
    };

    const { unsubscribe, onReady } = setup(writeEvent, finish);

    const keepAlive = setInterval(() => {
      writeEvent("heartbeat", "heartbeat");
    }, STREAM_KEEPALIVE_SECS * 1000);
    keepAlive.unref?.();

    stream.onAbort(() => {
      clearInterval(keepAlive);
      unsubscribe();
      finish();
    });

    try {
      if (onReady) {
        try {
          await onReady();
        } catch (err) {
          onReadyError?.(err);
          const message = err instanceof Error ? err.message : "Request failed";
          writeEvent("turn_error", { type: "turn_error", message });
          writeEvent("turn_done", { type: "turn_done", aborted: false });
          finish();
        }
      }
      await donePromise;
    } finally {
      clearInterval(keepAlive);
      unsubscribe();
      await writeQueue;
    }
  }) as never;
}

export async function createOrchApp(
  deps: OrchAppDeps,
): Promise<OpenAPIHono<OrchAppBindings>> {
  const app = new OpenAPIHono<OrchAppBindings>();
  const originAllowSet = new Set(deps.allowedOrigins);

  if (deps.pino) {
    app.use("*", pinoLogger({ pino: deps.pino }));
  }

  app.use(
    "*",
    cors({
      origin: (origin) => (originAllowSet.has(origin) ? origin : ""),
      credentials: true,
      allowHeaders: [
        "Authorization",
        "Content-Type",
        "Accept",
        "Last-Event-ID",
        "sentry-trace",
        "baggage",
      ],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      maxAge: 86_400,
    }),
  );

  app.onError((err, c) => {
    const ctx = `${c.req.method} ${c.req.path}`;
    if (err instanceof OrchError) {
      if (err.status >= 500) {
        deps.onUnhandledError?.(err, ctx);
      }
      return c.json(
        { error: err.message, code: err.code, details: err.details },
        err.status as never,
      );
    }
    deps.onUnhandledError?.(err, ctx);
    const message = err instanceof Error ? err.message : "Internal server error";
    return c.json({ error: message, code: ERROR_CODES.INTERNAL_ERROR }, 500);
  });

  const mastraServer = new MastraServer({
    app: app as unknown as HonoApp,
    mastra: deps.runtime.mastra,
    prefix: "/api",
    openapiPath: "/openapi.json",
  });

  mastraServer.registerContextMiddleware();

  app.openapi(healthRoute, (c) => {
    return c.json(
      {
        status: deps.isDraining() ? ("draining" as const) : ("ok" as const),
        version: "1.1.0",
        node: process.version,
      },
      200,
    );
  });

  app.get("/openapi.json", (c) => {
    return c.json(buildOpenApiDocument(), 200);
  });

  deps.mountPublicRoutes?.(app);

  const authGuard = async (c: Context<OrchAppBindings>, next: () => Promise<void>) => {
    if (deps.isPublicPath?.(c.req.path)) {
      return next();
    }
    const user = await deps.authenticate(c);
    if (!user) {
      throw OrchError.unauthenticated("Unauthorized");
    }
    c.set("user", user);
    const rc = (c as unknown as { get: (k: string) => unknown }).get("requestContext") as
      | { set: (k: string, v: unknown) => void }
      | undefined;
    if (rc) {
      rc.set(MASTRA_RESOURCE_ID_KEY, user.id);
      rc.set("orchUserId", user.id);
    }
    return next();
  };

  app.use("/v1/*", authGuard);
  app.use("/api/*", authGuard);

  const isOwnedSession = (sessionId: string, userId: string): boolean =>
    sessionId === userId || sessionId.startsWith(`${userId}:`);

  const assertOwnedThread = async (threadId: string, userId: string) => {
    const mem = await deps.runtime.storage.getStore("memory");
    const thread = await mem?.getThreadById({ threadId });
    if (!thread) {
      throw OrchError.notFound(`Thread not found: ${threadId}`);
    }
    if (thread.resourceId !== userId) {
      throw OrchError.forbidden("Thread does not belong to current user");
    }
    return thread;
  };

  app.use("/api/agent-controller/:controllerId/active-runs", () => {
    throw OrchError.forbidden("Global active runs endpoint is not permitted");
  });

  app.use("/api/agent-controller/:controllerId/sessions/:sessionId/*", async (c, next) => {
    const user = c.get("user");
    const sessionId = c.req.param("sessionId");
    if (!isOwnedSession(sessionId, user.id)) {
      throw OrchError.forbidden("Session does not belong to current user");
    }
    const threadId = c.req.param("threadId");
    if (threadId) {
      await assertOwnedThread(threadId, user.id);
    }
    if (
      c.req.method === "POST" &&
      (c.req.path.endsWith("/messages") ||
        c.req.path.endsWith("/steer") ||
        c.req.path.endsWith("/follow-up"))
    ) {
      await deps.runtime.assertBudget(user.id);
    }
    if (
      c.req.method === "POST" &&
      (c.req.path.endsWith("/thread") || c.req.path.endsWith("/threads/clone"))
    ) {
      try {
        const body = (await c.req.raw.clone().json()) as {
          threadId?: string;
          sourceThreadId?: string;
        };
        if (body.threadId) await assertOwnedThread(body.threadId, user.id);
        if (body.sourceThreadId) await assertOwnedThread(body.sourceThreadId, user.id);
      } catch (err) {
        if (err instanceof OrchError) throw err;
      }
    }
    return next();
  });

  app.use("/api/agent-controller/:controllerId/sessions/:sessionId", async (c, next) => {
    const user = c.get("user");
    const sessionId = c.req.param("sessionId");
    if (!isOwnedSession(sessionId, user.id)) {
      throw OrchError.forbidden("Session does not belong to current user");
    }
    return next();
  });

  app.post("/api/agent-controller/:controllerId/sessions", async (c, next) => {
    const user = c.get("user");
    try {
      const body = (await c.req.raw.clone().json()) as {
        resourceId?: string;
        sessionId?: string;
        threadId?: string;
      };
      if (body.resourceId && body.resourceId !== user.id) {
        throw OrchError.forbidden("resourceId must match authenticated user");
      }
      if (body.sessionId && !isOwnedSession(body.sessionId, user.id)) {
        throw OrchError.forbidden("sessionId must be scoped to authenticated user");
      }
      if (body.threadId) {
        const mem = await deps.runtime.storage.getStore("memory");
        const existing = await mem?.getThreadById({ threadId: body.threadId });
        if (existing && existing.resourceId !== user.id) {
          throw OrchError.forbidden("Thread does not belong to current user");
        }
      }
    } catch (err) {
      if (err instanceof OrchError) throw err;
    }
    return next();
  });

  app.use("/api/memory/threads/:threadId/*", async (c, next) => {
    const user = c.get("user");
    await assertOwnedThread(c.req.param("threadId"), user.id);
    return next();
  });

  app.use("/api/memory/threads/:threadId", async (c, next) => {
    const user = c.get("user");
    await assertOwnedThread(c.req.param("threadId"), user.id);
    return next();
  });

  app.use("/api/memory/threads", async (c, next) => {
    const user = c.get("user");
    if (c.req.method === "GET") {
      const rid = c.req.query("resourceId");
      if (rid !== user.id) {
        throw OrchError.forbidden("resourceId query parameter must match authenticated user");
      }
    } else if (c.req.method === "POST") {
      const body = (await c.req.raw.clone().json().catch(() => ({}))) as {
        resourceId?: string;
      };
      if (body.resourceId !== user.id) {
        throw OrchError.forbidden("resourceId must match authenticated user");
      }
    }
    return next();
  });

  app.use("/api/memory/*", async (c, next) => {
    const user = c.get("user");
    if (c.req.path === "/api/memory/status" || c.req.path === "/api/memory/config") {
      return next();
    }
    if (c.req.path.startsWith("/api/memory/threads")) {
      return next();
    }
    const queryResourceId = c.req.query("resourceId");
    const queryThreadId = c.req.query("threadId");
    if (queryResourceId && queryResourceId !== user.id) {
      throw OrchError.forbidden("resourceId must match authenticated user");
    }
    if (queryThreadId) {
      await assertOwnedThread(queryThreadId, user.id);
      return next();
    }
    if (c.req.method !== "GET") {
      const body = (await c.req.raw.clone().json().catch(() => ({}))) as {
        resourceId?: string;
        threadId?: string;
        messages?: Array<{ threadId?: string; resourceId?: string }>;
      };
      if (body.resourceId && body.resourceId !== user.id) {
        throw OrchError.forbidden("resourceId must match authenticated user");
      }
      if (body.threadId) {
        await assertOwnedThread(body.threadId, user.id);
        return next();
      }
      if (Array.isArray(body.messages) && body.messages.length > 0) {
        for (const msg of body.messages) {
          if (msg.resourceId && msg.resourceId !== user.id) {
            throw OrchError.forbidden("message resourceId must match authenticated user");
          }
          if (msg.threadId) {
            await assertOwnedThread(msg.threadId, user.id);
          }
        }
        return next();
      }
    }
    if (queryResourceId === user.id) {
      return next();
    }
    throw OrchError.forbidden("Memory request must be scoped to authenticated user");
  });

  app.use(
    "/api/agent-controller/:controllerId/sessions/:sessionId/threads/:threadId/messages",
    async (c, next) => {
      await next();
      await normalizeMastraMessagesResponse(c);
    },
  );

  app.use(
    "/api/agent-controller/:controllerId/sessions/:sessionId/stream",
    async (c, next) => {
      await next();
      normalizeMastraEventsResponse(c);
    },
  );

  app.use(
    "/api/agent-controller/:controllerId/sessions/:sessionId/events",
    async (c, next) => {
      await next();
      normalizeMastraEventsResponse(c);
    },
  );

  app.use(
    "/api/agent-controller/:controllerId/sessions/:sessionId",
    async (c, next) => {
      await next();
      await normalizeMastraSessionStateResponse(c, (threadId) =>
        deps.runtime.getThreadContextUsage(threadId),
      );
    },
  );

  app.use(
    "/api/agent-controller/:controllerId/sessions/:sessionId/state",
    async (c, next) => {
      await next();
      await normalizeMastraSessionStateResponse(c);
    },
  );

  await mastraServer.registerRoutes();

  deps.mountAuthedRoutes?.(app);

  app.openapi(authMeRoute, (c) => {
    return c.json(c.get("user"), 200);
  });

  app.openapi(bootstrapRoute, async (c) => {
    const user = c.get("user");
    const [budget, projects] = await Promise.all([
      deps.getBudget(user.id),
      deps.runtime.listProjects(user.id),
    ]);
    return c.json(
      {
        user,
        models: toModelOptionDtos(),
        limits: {
          maxAttachmentTotalBytes: MAX_ATTACHMENT_TOTAL_BYTES,
          maxAttachmentFileBytes: MAX_ATTACHMENT_SOURCE_BYTES,
          imageExtensions: [...RASTER_EXTENSIONS],
        },
        budget,
        projects: projects.filter((p) => !isScratchWorkspace(p.workspaceUri)),
      },
      200,
    );
  });

  app.openapi(budgetRoute, async (c) => {
    const user = c.get("user");
    const status = await deps.getBudget(user.id);
    return c.json(status, 200);
  });

  app.openapi(listProjectsRoute, async (c) => {
    const user = c.get("user");
    const list = await deps.runtime.listProjects(user.id);
    return c.json(
      list.filter((p) => !isScratchWorkspace(p.workspaceUri)),
      200,
    );
  });

  app.openapi(createProjectRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const meta = await deps.workspace.createProject(user.id, body);
    const project = await deps.runtime.createProject(user.id, body, meta);
    return c.json(project, 200);
  });

  app.openapi(deleteProjectRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const ok = await deps.runtime.deleteProject(user.id, id);
    if (!ok) {
      throw OrchError.notFound(`Project not found: ${id}`);
    }
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(warmProjectRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const project = await deps.runtime.getProject(user.id, id);
    if (!project) {
      throw OrchError.notFound(`Project not found: ${id}`);
    }
    if (deps.workspace.warmProject) {
      void deps.workspace.warmProject(user.id, project).catch(() => undefined);
    }
    return c.json({ ok: true as const }, 202);
  });

  app.openapi(listFilesRoute, async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    const list = await deps.workspace.listFiles(
      user.id,
      query.workspaceUri,
      query.dir,
    );
    return c.json(
      {
        workspaceUri: query.workspaceUri,
        entries: list.entries,
        truncated: list.truncated,
      },
      200,
    );
  });

  app.openapi(readFileContentRoute, async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    if (query.raw) {
      const { bytes, mime } = await deps.workspace.readFileBytes(
        user.id,
        query.workspaceUri,
        query.path,
      );
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { "Content-Type": mime },
      }) as never;
    }
    const content = await deps.workspace.readFileContent(
      user.id,
      query.workspaceUri,
      query.path,
    );
    return c.json(content, 200);
  });

  app.openapi(searchFilesRoute, async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    const res = await deps.workspace.searchFiles(
      user.id,
      query.workspaceUri,
      query.query,
    );
    return c.json(res, 200);
  });

  app.openapi(eventsStreamRoute, async (c) => {
    if (deps.isDraining()) {
      throw OrchError.unavailable("Server is restarting, please reconnect");
    }
    const user = c.get("user");
    const query = c.req.valid("query");
    const lastEventIdHeader = c.req.header("last-event-id");
    const lastSeq = lastEventIdHeader ? Number.parseInt(lastEventIdHeader, 10) : 0;

    return createSseResponse(c, (writeEvent) => {
      const unsubUser = deps.runtime.events.subscribeUser(user.id, (ev) => {
        writeEvent(ev.type, ev, String(ev.seq));
      });
      const unsubExtra = deps.onUserEventsSubscribe?.(user.id, query.workspaceUri);
      return {
        unsubscribe: () => {
          unsubUser();
          unsubExtra?.();
        },
        onReady: async () => {
          if (Number.isFinite(lastSeq) && lastSeq > 0) {
            const { events, resyncRequired } = deps.runtime.events.replaySince(
              user.id,
              lastSeq,
            );
            if (resyncRequired) {
              const seq = deps.runtime.events.nextSeq();
              writeEvent("resync_required", { type: "resync_required", seq }, String(seq));
            } else {
              for (const ev of events) {
                writeEvent(ev.type, ev, String(ev.seq));
              }
            }
          }
        },
      };
    });
  });

  app.openapi(transcribeTokenRoute, async (c) => {
    if (!deps.integrations.createTranscribeToken) {
      throw OrchError.unavailable("Transcription token issuance is only available on Cloud");
    }
    const user = c.get("user");
    const token = await deps.integrations.createTranscribeToken(user.id);
    return c.json(token, 200);
  });

  app.openapi(webSearchRoute, async (c) => {
    const body = c.req.valid("json");
    const res = await deps.integrations.webSearch(body, c.req.raw.signal);
    return c.json(res, 200);
  });

  app.openapi(composioToolkitsRoute, async (c) => {
    const user = c.get("user");
    const toolkits = await deps.integrations.listToolkits(user.id);
    return c.json({ toolkits }, 200);
  });

  app.openapi(composioSearchRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const tools = await deps.integrations.searchTools(
      user.id,
      body.query,
      body.toolkit,
      body.limit,
      c.req.raw.signal,
    );
    return c.json({ tools }, 200);
  });

  app.openapi(composioExecuteRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const res = await deps.integrations.executeTool(
      user.id,
      body.slug,
      body.arguments,
      c.req.raw.signal,
    );
    return c.json(res, 200);
  });

  app.openapi(composioConnectRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const res = await deps.integrations.connectToolkit(
      user.id,
      body.toolkit,
      body.callbackUrl,
    );
    return c.json(res, 200);
  });

  app.openapi(composioDisconnectRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    await deps.integrations.disconnectConnection(user.id, id);
    return c.json({ ok: true as const }, 200);
  });

  return app;
}
