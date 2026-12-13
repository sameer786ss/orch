import { OpenAPIHono } from "@hono/zod-openapi";
import {
  CLOUD_SCRATCH_WORKSPACE,
  ERROR_CODES,
  LOCAL_SCRATCH_WORKSPACE,
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  RASTER_EXTENSIONS,
  STREAM_KEEPALIVE_SECS,
  toModelOptionDtos,
  type AndroidReleaseDto,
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
  type WebSearchArgsDto,
  type WebSearchResponseDto,
} from "@orch/protocol";
import { buildOpenApiDocument } from "@orch/protocol/openapi";
import {
  authMeRoute,
  bootstrapRoute,
  budgetRoute,
  chatAbortRoute,
  chatCompactRoute,
  chatSendRoute,
  chatStreamGetRoute,
  chatStreamPostRoute,
  composioConnectRoute,
  composioDisconnectRoute,
  composioExecuteRoute,
  composioSearchRoute,
  composioToolkitsRoute,
  createProjectRoute,
  deleteProjectRoute,
  deleteSessionRoute,
  downloadUploadRoute,
  eventsStreamRoute,
  healthRoute,
  listFilesRoute,
  listProjectsRoute,
  listSessionsRoute,
  readFileContentRoute,
  searchFilesRoute,
  sessionDiffRoute,
  sessionHistoryRoute,
  updateSessionModelRoute,
  uploadFileRoute,
  utilityTitleRoute,
  warmProjectRoute,
  webSearchRoute,
} from "@orch/protocol/routes";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import type { z } from "zod";
import type { UserEventHub } from "../agent/events.ts";
import type { OrchHost } from "../agent/host.ts";
import type { OrchRepository } from "../db/repo.ts";
import { OrchError } from "../errors.ts";
import type { OrchUploadStore } from "../workspace/uploads.ts";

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
  generateTitle(userId: string, prompt: string): Promise<string>;
}

export interface OrchAppWorkspaceService {
  createProject(
    userId: string,
    body: CreateProjectRequestDto,
  ): Promise<Omit<ProjectDto, "createdAt" | "updatedAt">>;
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
  repo: OrchRepository;
  host: OrchHost;
  events: UserEventHub;
  uploads: OrchUploadStore;
  workspace: OrchAppWorkspaceService;
  integrations: OrchAppIntegrations;
  allowedOrigins: readonly string[];
  isDraining: () => boolean;
  authenticate: (c: Context<OrchAppBindings>) => Promise<AuthUserDto | null>;
  isPublicPath?: (path: string) => boolean;
  onRequest?: (info: { method: string; path: string; status: number; durationMs: number }) => void;
  onUnhandledError?: (err: unknown, context?: string) => void;
  getBudget: (userId: string) => Promise<BudgetStatusDto>;
  getLatestAndroidRelease?: () => Promise<AndroidReleaseDto | null>;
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

function subscribeSessionViewSse(
  host: OrchHost,
  sessionId: string,
  writeEvent: (event: string, data: unknown) => void,
  finish: () => void,
): () => void {
  return host.subscribeSessionViewEvents(sessionId, (event) => {
    writeEvent(event.type, event);
    if (event.type === "turn_done") {
      finish();
    }
  });
}

export function createOrchApp(deps: OrchAppDeps): OpenAPIHono<OrchAppBindings> {
  const app = new OpenAPIHono<OrchAppBindings>();
  const originAllowSet = new Set(deps.allowedOrigins);

  app.use("*", async (c, next) => {
    const start = Date.now();
    await next();
    deps.onRequest?.({
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Date.now() - start,
    });
  });

  app.use(
    "*",
    cors({
      origin: (origin) => (originAllowSet.has(origin) ? origin : ""),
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
    return c.json(
      { error: message, code: ERROR_CODES.INTERNAL_ERROR },
      500,
    );
  });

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

  app.use("/v1/*", async (c, next) => {
    if (deps.isPublicPath?.(c.req.path)) {
      return next();
    }
    const user = await deps.authenticate(c);
    if (!user) {
      throw OrchError.unauthenticated("Unauthorized");
    }
    c.set("user", user);
    return next();
  });

  deps.mountAuthedRoutes?.(app);

  app.openapi(authMeRoute, (c) => {
    return c.json(c.get("user"), 200);
  });

  app.openapi(bootstrapRoute, async (c) => {
    const user = c.get("user");
    const [budget, projects, latestAndroidRelease] = await Promise.all([
      deps.getBudget(user.id),
      deps.repo.listProjects(user.id),
      deps.getLatestAndroidRelease ? deps.getLatestAndroidRelease() : Promise.resolve(null),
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
        latestAndroidRelease,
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
    const list = await deps.repo.listProjects(user.id);
    return c.json(
      list.filter((p) => !isScratchWorkspace(p.workspaceUri)),
      200,
    );
  });

  app.openapi(createProjectRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const created = await deps.workspace.createProject(user.id, body);
    const project = await deps.repo.upsertProject(user.id, created);
    return c.json(project, 200);
  });

  app.openapi(deleteProjectRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const ok = await deps.repo.deleteProject(user.id, id);
    if (!ok) {
      throw OrchError.notFound(`Project not found: ${id}`);
    }
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(warmProjectRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const project = await deps.repo.getProject(user.id, id);
    if (!project) {
      throw OrchError.notFound(`Project not found: ${id}`);
    }
    if (deps.workspace.warmProject) {
      void deps.workspace.warmProject(user.id, project).catch(() => undefined);
    }
    return c.json({ ok: true as const }, 202);
  });

  app.openapi(listSessionsRoute, async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    const page = await deps.host.listSessions(user.id, {
      workspaceUri: query.workspaceUri,
      limit: query.limit,
      cursor: query.cursor,
    });
    return c.json(page, 200);
  });

  app.openapi(sessionHistoryRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    const history = await deps.host.getSessionHistory(
      user.id,
      id,
      query.limit ?? 200,
      query.before,
    );
    return c.json(history as never, 200);
  });

  app.openapi(sessionDiffRoute, async (c) => {
    const user = c.get("user");
    const { id, toolCallId } = c.req.valid("param");
    const diff = await deps.host.getSessionDiff(user.id, id, toolCallId);
    return c.json(diff, 200);
  });

  app.openapi(updateSessionModelRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const updated = await deps.host.updateSessionModel(user.id, id, body);
    return c.json(updated, 200);
  });

  app.openapi(deleteSessionRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const ok = await deps.host.deleteSession(user.id, id);
    if (!ok) {
      throw OrchError.notFound(`Session not found: ${id}`);
    }
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(chatSendRoute, async (c) => {
    if (deps.isDraining()) {
      throw OrchError.unavailable("Server is restarting, please retry");
    }
    const user = c.get("user");
    const body = c.req.valid("json");
    const res = await deps.host.sendChat(user.id, body);
    return c.json(res, 202);
  });

  app.openapi(chatStreamPostRoute, async (c) => {
    if (deps.isDraining()) {
      throw OrchError.unavailable("Server is restarting, please retry");
    }
    const user = c.get("user");
    const body = c.req.valid("json");
    return createSseResponse(
      c,
      (writeEvent, finish) => ({
        unsubscribe: subscribeSessionViewSse(deps.host, body.sessionId, writeEvent, finish),
        onReady: () => deps.host.sendChat(user.id, body).then(() => undefined),
      }),
      (err) => deps.onUnhandledError?.(err, `${c.req.method} ${c.req.path}`),
    );
  });

  app.openapi(chatStreamGetRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const query = c.req.valid("query");
    const includeHistory = query.includeHistory ?? true;
    const sessionRecord = await deps.repo.getSession(user.id, id);
    if (!sessionRecord) {
      throw OrchError.notFound(`Session not found: ${id}`);
    }
    return createSseResponse(
      c,
      (writeEvent, finish) => ({
        unsubscribe: subscribeSessionViewSse(deps.host, id, writeEvent, finish),
        onReady: async () => {
          const sync = await deps.host.getTurnSyncEvent(user.id, id, includeHistory);
          writeEvent("turn_sync", sync);
          if (!sync.isRunning) {
            writeEvent("turn_done", { type: "turn_done", aborted: false });
            finish();
          }
        },
      }),
      (err) => deps.onUnhandledError?.(err, `${c.req.method} ${c.req.path}`),
    );
  });

  app.openapi(chatAbortRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const res = await deps.host.abortChat(user.id, body.sessionId);
    return c.json(res, 200);
  });

  app.openapi(chatCompactRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const res = await deps.host.compactChat(user.id, body.sessionId);
    return c.json(res, 200);
  });

  app.openapi(uploadFileRoute, async (c) => {
    if (deps.isDraining()) {
      throw OrchError.unavailable("Server is restarting, please retry");
    }
    const user = c.get("user");
    const query = c.req.valid("query");
    const contentType = c.req.header("content-type") || "application/octet-stream";
    const buf = Buffer.from(await c.req.arrayBuffer());
    if (buf.byteLength > MAX_ATTACHMENT_SOURCE_BYTES) {
      throw OrchError.payloadTooLarge(
        `Upload exceeds max size of ${MAX_ATTACHMENT_SOURCE_BYTES} bytes`,
      );
    }
    const ref = await deps.uploads.save(
      user.id,
      query.workspaceUri,
      query.sessionId,
      {
        bytes: buf,
        mime: contentType,
        name: query.name,
        width: query.width,
        height: query.height,
      },
    );
    return c.json(ref, 200);
  });

  app.openapi(downloadUploadRoute, async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    const downloaded = await deps.uploads.read(
      user.id,
      query.workspaceUri,
      query.key,
    );
    return new Response(new Uint8Array(downloaded.bytes), {
      status: 200,
      headers: {
        "Content-Type": downloaded.mime,
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    }) as never;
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
      const unsubUser = deps.events.subscribeUser(user.id, (ev) => {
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
            const { events, resyncRequired } = deps.events.replaySince(user.id, lastSeq);
            if (resyncRequired) {
              const seq = deps.events.nextSeq();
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

  app.openapi(utilityTitleRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const title = await deps.integrations.generateTitle(user.id, body.prompt);
    return c.json({ title }, 200);
  });

  return app;
}
