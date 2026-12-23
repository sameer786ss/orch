import { OpenAPIHono } from "@hono/zod-openapi";
import type { ExecutionDriver } from "@orch/exec";
import type { OrchHarness } from "@orch/harness";
import {
  CLOUD_DEFAULT_WORKSPACE,
  DEFAULT_MODEL_ID,
  DEFAULT_THINKING_LEVEL,
  ERROR_CODES,
  LOCAL_DEFAULT_WORKSPACE,
  MAX_ATTACHMENT_SOURCE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  ORCH_VERSION,
  OrchError,
  RASTER_EXTENSIONS,
  STREAM_KEEPALIVE_SECS,
  isValidModelId,
  toModelOptionDtos,
  type AuthUserDto,
  type BudgetStatusDto,
  type RegisterWorkspaceRequestDto,
  type WorkspaceRefDto,
} from "@orch/protocol";
import { toThreadSummaryDto, toWorkspaceRefDto } from "@orch/storage";
import { buildOpenApiDocument } from "@orch/protocol/openapi";
import {
  authMeRoute,
  bootstrapRoute,
  budgetRoute,
  cancelRunRoute,
  createThreadRoute,
  deleteThreadRoute,
  deleteToolPolicyRoute,
  deleteWorkspaceRoute,
  eventsStreamRoute,
  getThreadRoute,
  healthRoute,
  listFilesRoute,
  listThreadsRoute,
  listToolPoliciesRoute,
  listWorkspacesRoute,
  readFileContentRoute,
  registerWorkspaceRoute,
  respondInteractionRoute,
  searchFilesRoute,
  startRunRoute,
  steerRunRoute,
  updateThreadRoute,
  warmWorkspaceRoute,
} from "@orch/protocol/routes";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { pinoLogger } from "hono-pino";
import { streamSSE } from "hono/streaming";
import type pino from "pino";

const MAX_PENDING_SSE_WRITES = 500;
const MAX_REQUEST_BODY_BYTES = 30 * 1024 * 1024;

export interface OrchHttpBindings {
  Variables: {
    user: AuthUserDto;
  };
}

export interface OrchHttpWorkspaceService {
  registerWorkspace(
    userId: string,
    body: RegisterWorkspaceRequestDto,
  ): Promise<WorkspaceRefDto>;
  afterWorkspaceRegistered?(
    userId: string,
    saved: WorkspaceRefDto,
    body: RegisterWorkspaceRequestDto,
  ): void;
  warmWorkspace?(userId: string, workspaceUri: string): Promise<void>;
  deleteWorkspace?(
    userId: string,
    workspaceUri: string,
    sandboxId: string | null,
  ): Promise<void>;
  resolveDriver(userId: string, workspaceUri: string): Promise<ExecutionDriver>;
}

export interface OrchHttpDeps {
  harness: OrchHarness;
  pino?: pino.Logger;
  workspace: OrchHttpWorkspaceService;
  allowedOrigins: readonly string[];
  isDraining: () => boolean;
  authenticate: (c: Context<OrchHttpBindings>) => Promise<AuthUserDto | null>;
  verifyInteractionActionToken?: (
    interactionId: string,
    actionToken: string,
  ) => AuthUserDto | null;
  isPublicPath?: (path: string) => boolean;
  onUnhandledError?: (err: unknown, context?: string) => void;
  getBudget: (userId: string) => Promise<BudgetStatusDto>;
  vapidPublicKey?: string | null;
  onUserEventsSubscribe?: (userId: string, workspaceUri?: string) => () => void;
  mountPublicRoutes?: (app: OpenAPIHono<OrchHttpBindings>) => void;
  mountAuthedRoutes?: (app: OpenAPIHono<OrchHttpBindings>) => void;
}

function createSseResponse(
  c: Context<OrchHttpBindings>,
  setup: (
    writeEvent: (event: string, data: unknown, id?: string) => void,
    finish: () => void,
  ) => {
    unsubscribe: () => void;
    heartbeatData?: () => unknown;
    onReady?: () => void;
  },
) {
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    let finished = false;
    let resolveDone: (() => void) | null = null;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    let writeQueue = Promise.resolve();
    let pendingWrites = 0;

    const finish = () => {
      if (finished) return;
      finished = true;
      resolveDone?.();
    };

    const writeEvent = (event: string, data: unknown, id?: string) => {
      if (finished || stream.aborted || stream.closed) return;
      if (pendingWrites >= MAX_PENDING_SSE_WRITES) {
        finish();
        return;
      }
      pendingWrites += 1;
      const payload = typeof data === "string" ? data : JSON.stringify(data);
      writeQueue = writeQueue
        .then(() => {
          pendingWrites = Math.max(0, pendingWrites - 1);
          if (finished || stream.aborted || stream.closed) return undefined;
          return stream.writeSSE({
            ...(id ? { id } : {}),
            event,
            data: payload,
          });
        })
        .catch(() => {
          finish();
        });
    };

    const { unsubscribe, heartbeatData, onReady } = setup(writeEvent, finish);
    let unsubscribed = false;
    const unsubscribeOnce = () => {
      if (unsubscribed) return;
      unsubscribed = true;
      unsubscribe();
    };

    const keepAlive = setInterval(() => {
      writeEvent("heartbeat", heartbeatData ? heartbeatData() : "heartbeat");
    }, STREAM_KEEPALIVE_SECS * 1000);
    keepAlive.unref?.();

    stream.onAbort(() => {
      clearInterval(keepAlive);
      unsubscribeOnce();
      finish();
    });

    try {
      onReady?.();
      await donePromise;
    } finally {
      clearInterval(keepAlive);
      unsubscribeOnce();
      await writeQueue;
    }
  }) as never;
}

export function createOrchHttpApp(deps: OrchHttpDeps): OpenAPIHono<OrchHttpBindings> {
  const app = new OpenAPIHono<OrchHttpBindings>();
  const originAllowSet = new Set(deps.allowedOrigins);
  const { storage, events } = deps.harness.deps;

  const assertWorkspaceAccess = async (userId: string, workspaceUri: string): Promise<void> => {
    const uri = workspaceUri.trim();
    if (!uri) {
      throw OrchError.badRequest("workspaceUri must not be empty");
    }
    if (uri === CLOUD_DEFAULT_WORKSPACE || uri === LOCAL_DEFAULT_WORKSPACE) {
      return;
    }
    const existing = await storage.getWorkspace(userId, uri);
    if (!existing) {
      throw OrchError.notFound(`Workspace not found: ${uri}`);
    }
  };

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
      if (err.reportable) {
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

  app.openapi(healthRoute, (c) => {
    return c.json(
      {
        status: deps.isDraining() ? ("draining" as const) : ("ok" as const),
        version: ORCH_VERSION,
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
    const contentLengthHeader = c.req.header("content-length");
    if (contentLengthHeader && /^\d+$/.test(contentLengthHeader.trim())) {
      if (Number(contentLengthHeader.trim()) > MAX_REQUEST_BODY_BYTES) {
        throw OrchError.payloadTooLarge("Request body exceeds maximum allowed size.");
      }
    }

    if (deps.isDraining()) {
      const allowDuringDrain =
        c.req.method === "POST" &&
        (/^\/v1\/runs\/[^/]+\/cancel$/.test(c.req.path) ||
          /^\/v1\/interactions\/[^/]+\/respond$/.test(c.req.path) ||
          c.req.path === "/v1/auth/logout");
      if (!allowDuringDrain) {
        throw OrchError.unavailable("Server is restarting, please retry shortly");
      }
    }

    if (deps.isPublicPath?.(c.req.path)) {
      return next();
    }

    // Allow signed interaction actionToken for background notification actions
    if (
      c.req.method === "POST" &&
      /^\/v1\/interactions\/[^/]+\/respond$/.test(c.req.path) &&
      deps.verifyInteractionActionToken &&
      c.req.header("content-type")?.toLowerCase().includes("application/json")
    ) {
      const cloned = (await c.req.raw.clone().json().catch(() => null)) as {
        actionToken?: string;
      } | null;
      const interactionId = c.req.path.split("/")[3]!;
      if (cloned?.actionToken) {
        const tokenUser = deps.verifyInteractionActionToken(interactionId, cloned.actionToken);
        if (tokenUser) {
          const interaction = await storage.getInteraction(interactionId);
          if (interaction && interaction.userId === tokenUser.id && interaction.status === "pending") {
            c.set("user", tokenUser);
            return next();
          }
        }
      }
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
    const [threads, workspaces] = await Promise.all([
      storage.listThreads(user.id),
      storage.listWorkspaces(user.id),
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
        threads: threads.map(toThreadSummaryDto),
        workspaces: workspaces.map(toWorkspaceRefDto),
        vapidPublicKey: deps.vapidPublicKey ?? null,
      },
      200,
    );
  });

  app.openapi(budgetRoute, async (c) => {
    const user = c.get("user");
    const status = await deps.getBudget(user.id);
    return c.json(status, 200);
  });

  app.openapi(listWorkspacesRoute, async (c) => {
    const user = c.get("user");
    const list = await storage.listWorkspaces(user.id);
    return c.json(list.map(toWorkspaceRefDto), 200);
  });

  app.openapi(registerWorkspaceRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const ws = await deps.workspace.registerWorkspace(user.id, body);
    const saved = await storage.upsertWorkspace({
      userId: user.id,
      workspaceUri: ws.workspaceUri,
      label: ws.label,
      repoUrl: ws.repoUrl ?? null,
    });
    const dto = toWorkspaceRefDto(saved);
    deps.workspace.afterWorkspaceRegistered?.(user.id, dto, body);
    return c.json(dto, 200);
  });

  app.openapi(warmWorkspaceRoute, async (c) => {
    const user = c.get("user");
    const { workspaceUri } = c.req.valid("json");
    await assertWorkspaceAccess(user.id, workspaceUri);
    if (deps.workspace.warmWorkspace) {
      void deps.workspace.warmWorkspace(user.id, workspaceUri).catch((err) => {
        deps.onUnhandledError?.(err, "warmWorkspace");
      });
    }
    return c.json({ ok: true as const }, 202);
  });

  app.openapi(deleteWorkspaceRoute, async (c) => {
    const user = c.get("user");
    const workspaceUri = c.req.valid("query").workspaceUri.trim();
    if (
      !workspaceUri ||
      workspaceUri === CLOUD_DEFAULT_WORKSPACE ||
      workspaceUri === LOCAL_DEFAULT_WORKSPACE
    ) {
      throw OrchError.badRequest("The default workspace cannot be deleted.");
    }
    const existing = await storage.getWorkspace(user.id, workspaceUri);
    if (!existing) {
      throw OrchError.notFound(`Workspace not found: ${workspaceUri}`);
    }
    await deps.harness.cancelRunsForWorkspace(user.id, workspaceUri);
    await deps.workspace.deleteWorkspace?.(user.id, workspaceUri, existing.sandboxId);
    const ok = await storage.deleteWorkspace(user.id, workspaceUri);
    if (!ok) {
      throw OrchError.notFound(`Workspace not found: ${workspaceUri}`);
    }
    events.publishUser(user.id, {
      type: "workspace_deleted",
      workspaceUri,
    });
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(listThreadsRoute, async (c) => {
    const user = c.get("user");
    const rows = await storage.listThreads(user.id);
    return c.json(rows.map(toThreadSummaryDto), 200);
  });

  app.openapi(createThreadRoute, async (c) => {
    const user = c.get("user");
    const body = c.req.valid("json");
    const created = await deps.harness.createThread(user.id, {
      workspaceUri: body.workspaceUri,
      workspaceLabel: body.workspaceLabel,
      modelId: body.modelId ?? DEFAULT_MODEL_ID,
      thinkingLevel: body.thinkingLevel ?? DEFAULT_THINKING_LEVEL,
      title: body.title,
    });
    return c.json(created, 200);
  });

  app.openapi(getThreadRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const snap = await deps.harness.getThreadSnapshot(user.id, id);
    return c.json(snap, 200);
  });

  app.openapi(updateThreadRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    if (body.modelId !== undefined && !isValidModelId(body.modelId)) {
      throw OrchError.badRequest(`Unsupported model: ${body.modelId}`);
    }
    const updated = await storage.updateThread(user.id, id, body);
    if (!updated) throw OrchError.notFound(`Thread not found: ${id}`);
    const dto = toThreadSummaryDto(updated);
    events.publishUser(user.id, { type: "thread_updated", thread: dto });
    return c.json(dto, 200);
  });

  app.openapi(deleteThreadRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const ok = await deps.harness.deleteThread(user.id, id);
    if (!ok) throw OrchError.notFound(`Thread not found: ${id}`);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(startRunRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const res = await deps.harness.startRun(user.id, id, body);
    return c.json(res, 200);
  });

  app.openapi(steerRunRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    await deps.harness.steerThread(user.id, id, body);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(cancelRunRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const ok = await deps.harness.cancelRun(user.id, id);
    if (!ok) throw OrchError.notFound(`Run not found: ${id}`);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(respondInteractionRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const res = await deps.harness.respondInteraction(user.id, id, {
      decision: body.decision,
      answer: body.answer,
    });
    return c.json(res, 200);
  });

  app.openapi(listToolPoliciesRoute, async (c) => {
    const user = c.get("user");
    const list = await storage.listToolPolicies(user.id);
    return c.json(list, 200);
  });

  app.openapi(deleteToolPolicyRoute, async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const ok = await storage.deleteToolPolicy(user.id, id);
    if (!ok) throw OrchError.notFound(`Tool policy not found: ${id}`);
    return c.json({ ok: true as const }, 200);
  });

  app.openapi(listFilesRoute, async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    await assertWorkspaceAccess(user.id, query.workspaceUri);
    const driver = await deps.workspace.resolveDriver(user.id, query.workspaceUri);
    const list = await driver.listFiles(query.dir);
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
    await assertWorkspaceAccess(user.id, query.workspaceUri);
    const driver = await deps.workspace.resolveDriver(user.id, query.workspaceUri);
    if (query.raw) {
      const { bytes, mime } = await driver.readFileBytes(query.path);
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: { "Content-Type": mime },
      }) as never;
    }
    const content = await driver.readFileContent(query.path);
    return c.json(content, 200);
  });

  app.openapi(searchFilesRoute, async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    await assertWorkspaceAccess(user.id, query.workspaceUri);
    const driver = await deps.workspace.resolveDriver(user.id, query.workspaceUri);
    const res = await driver.searchFiles(query.query);
    return c.json(res, 200);
  });

  app.openapi(eventsStreamRoute, async (c) => {
    if (deps.isDraining()) {
      throw OrchError.unavailable("Server is restarting, please reconnect");
    }
    const user = c.get("user");
    const query = c.req.valid("query");
    const lastEventIdHeader = c.req.header("last-event-id")?.trim();
    const parsedLastSeq =
      lastEventIdHeader && /^\d+$/.test(lastEventIdHeader) ? Number(lastEventIdHeader) : 0;
    const lastSeq = Number.isSafeInteger(parsedLastSeq) ? parsedLastSeq : 0;

    return createSseResponse(c, (writeEvent) => {
      // Buffer live events emitted synchronously while replay events are written first
      let ready = false;
      const bufferedLive: Array<{ event: string; data: unknown; id: string }> = [];

      const { replay, unsubscribe: unsubUser } = events.subscribeWithReplay(
        user.id,
        lastSeq,
        (ev) => {
          if (!ready) {
            bufferedLive.push({ event: ev.type, data: ev, id: String(ev.seq) });
            return;
          }
          writeEvent(ev.type, ev, String(ev.seq));
        },
      );
      const unsubExtra = deps.onUserEventsSubscribe?.(user.id, query.workspaceUri);

      return {
        unsubscribe: () => {
          unsubUser();
          unsubExtra?.();
        },
        heartbeatData: () => ({
          type: "heartbeat",
          seq: events.currentSeq(user.id),
        }),
        onReady: () => {
          if (Number.isFinite(lastSeq) && lastSeq > 0) {
            if (replay.resyncRequired) {
              writeEvent(
                "resync_required",
                { type: "resync_required", seq: replay.currentSeq },
                String(replay.currentSeq),
              );
            } else {
              for (const ev of replay.events) {
                writeEvent(ev.type, ev, String(ev.seq));
              }
            }
          }
          ready = true;
          for (const item of bufferedLive) {
            writeEvent(item.event, item.data, item.id);
          }
          bufferedLive.length = 0;
        },
      };
    });
  });

  return app;
}
