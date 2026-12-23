import "./instrument.ts";
import { getRequestListener } from "@hono/node-server";
import { validateGitRepoUrl } from "@orch/exec";
import {
  CloudE2bManager,
  E2B_WORKSPACE_ROOT,
  E2bExecDriver,
  SANDBOX_USER,
} from "@orch/exec/e2b";
import {
  BudgetService,
  CloudAuthService,
  CloudGateways,
  CloudPushService,
  GATEWAY_PUBLIC_PATHS,
  SESSION_COOKIE_NAME,
  mountGatewayAuthedRoutes,
  mountGatewayPublicRoutes,
} from "@orch/gateway";
import { OrchHarness, UserEventHub } from "@orch/harness";
import { createOrchHttpApp, createOrchPino } from "@orch/http";
import {
  ALLOWED_CORS_ORIGINS,
  CLOUD_DEFAULT_WORKSPACE,
  CLOUD_WORKSPACE_PREFIX,
  DEFAULT_WORKSPACE_LABEL,
  GEMINI_OPENAI_BASE_URL,
  NVIDIA_BASE_URL,
  OrchError,
  TERMINAL_MAX_COLS,
  TERMINAL_MAX_ROWS,
  TERMINAL_MIN_COLS,
  TERMINAL_MIN_ROWS,
  TerminalClientFrameSchema,
  isBilledModel,
} from "@orch/protocol";
import { PostgresOrchStorage } from "@orch/storage/pg";
import * as Sentry from "@sentry/node";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Pool } from "pg";
import sdNotify from "sd-notify";
import { WebSocket, WebSocketServer } from "ws";
import { loadCloudConfig } from "./config.ts";

const WS_HEARTBEAT_MS = 25_000;
const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;
const ALLOWED_ORIGIN_SET = new Set<string>(ALLOWED_CORS_ORIGINS);
const pinoLogger = createOrchPino("orch-cloud");

function httpStatusLine(status: number): string {
  switch (status) {
    case 400:
      return "400 Bad Request";
    case 401:
      return "401 Unauthorized";
    case 403:
      return "403 Forbidden";
    case 404:
      return "404 Not Found";
    case 429:
      return "429 Too Many Requests";
    case 503:
      return "503 Service Unavailable";
    default:
      return "500 Internal Server Error";
  }
}

function readCookieFromHeader(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    if (part.slice(0, eqIdx).trim() === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return undefined;
}

async function main() {
  const config = loadCloudConfig();

  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 20,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on("error", (err) => {
    pinoLogger.warn({ err }, "pg pool idle client error");
  });

  const storage = new PostgresOrchStorage(pool);
  await storage.init();

  const events = new UserEventHub();
  const reportAreaError = (area: string) => (err: unknown, context: string) => {
    pinoLogger.error({ err, area, context }, `${area} error`);
    Sentry.withScope((scope) => {
      scope.setTag("orch.area", area);
      scope.setTag("orch.context", context);
      Sentry.captureException(err);
    });
  };

  const auth = new CloudAuthService(
    { vertexProjectId: config.vertexProjectId, actionTokenSecret: config.actionTokenSecret },
    storage,
    reportAreaError("auth"),
  );
  const budget = new BudgetService(storage);
  const gateways = new CloudGateways(
    {
      nvidiaApiKey: config.nvidiaApiKey,
      geminiApiKeys: config.geminiApiKeys,
      tavilyApiKey: config.tavilyApiKey,
      composioApiKey: config.composioApiKey,
      assemblyAiApiKey: config.assemblyAiApiKey,
    },
    budget,
    events,
    reportAreaError("gateway"),
  );
  const push = new CloudPushService(
    {
      vapidPublicKey: config.vapidPublicKey,
      vapidPrivateKey: config.vapidPrivateKey,
      vapidSubject: config.vapidSubject,
    },
    storage,
    auth,
    reportAreaError("push"),
  );

  const activeTerminals = new Map<string, number>();
  const terminalKey = (userId: string, workspaceUri: string) => `${userId}::${workspaceUri}`;

  const e2b = new CloudE2bManager({
    e2bApiKey: config.e2bApiKey,
    e2bTemplateId: config.e2bTemplateId,
    maxSandboxLeasesPerUser: config.maxSandboxLeasesPerUser,
    maxSandboxLeasesTotal: config.maxSandboxLeasesTotal,
  });

  let harnessRef: OrchHarness | null = null;
  e2b.setActiveCheck((userId, workspaceUri) => {
    if ((activeTerminals.get(terminalKey(userId, workspaceUri)) ?? 0) > 0) return true;
    return harnessRef?.isWorkspaceActive(userId, workspaceUri) ?? false;
  });
  e2b.startSweep();

  const resolveUserSandbox = async (
    userId: string,
    workspaceUri: string,
    initGit?: boolean,
  ) => {
    const ws = await storage.getWorkspace(userId, workspaceUri);
    if (!ws && workspaceUri !== CLOUD_DEFAULT_WORKSPACE) {
      throw OrchError.notFound(`Workspace not found: ${workspaceUri}`);
    }
    const prevSandboxId = ws?.sandboxId ?? null;
    const sandbox = await e2b.ensureSandbox(userId, workspaceUri, {
      repoUrl: ws?.repoUrl ?? null,
      knownSandboxId: prevSandboxId,
      initGit,
    });
    if (sandbox.sandboxId && sandbox.sandboxId !== prevSandboxId) {
      const attached = await storage.setWorkspaceSandboxId(userId, workspaceUri, sandbox.sandboxId);
      if (!attached) {
        await e2b.killSandbox(userId, workspaceUri, sandbox.sandboxId).catch(() => undefined);
        throw OrchError.notFound(`Workspace not found: ${workspaceUri}`);
      }
    }
    return sandbox;
  };

  const makeDriver = (userId: string, workspaceUri: string) =>
    new E2bExecDriver({
      userId,
      workspaceUri,
      e2b,
      resolveSandbox: () => resolveUserSandbox(userId, workspaceUri),
      onFileWritten: (relPath) => {
        events.publishUser(userId, {
          type: "workspace_files_changed",
          workspaceUri,
          paths: [relPath],
        });
      },
    });

  const harness = new OrchHarness({
    storage,
    events,
    defaultWorkspaceUri: CLOUD_DEFAULT_WORKSPACE,
    resolveExecutionDriver: async ({ userId, workspaceUri }) => makeDriver(userId, workspaceUri),
    resolveMainLlmEndpoint: async () => ({
      baseUrl: NVIDIA_BASE_URL,
      apiKey: config.nvidiaApiKey,
    }),
    resolveUtilityLlmEndpoint: async () => ({
      baseUrl: GEMINI_OPENAI_BASE_URL,
      apiKey: gateways.nextGeminiKey(),
    }),
    gateway: {
      webSearch: (args, signal) => gateways.webSearch(args, signal),
      getComposioMetaTools: (userId, signal) => gateways.getComposioMetaTools(userId, signal),
      executeComposioMetaTool: (userId, input, signal) =>
        gateways.executeComposioMetaTool(userId, input, signal),
      listConnectedToolkits: async (userId) => {
        const toolkits = await gateways.listToolkits(userId);
        return toolkits.filter((t) => t.connected).map((t) => t.name);
      },
    },
    checkBudgetBeforeRun: async (userId) => {
      await budget.assertAvailable(userId);
    },
    onTurnUsage: async (userId, _threadId, usage, modelId) => {
      if (!isBilledModel(modelId)) return;
      const updated = await budget.recordUsage(userId, {
        input: usage.promptTokens,
        output: usage.completionTokens,
        modelId,
      });
      events.publishUser(userId, { type: "budget_updated", budget: updated });
    },
    onInteractionCreated: (userId, thread, interaction) =>
      push.notifyInteractionRequired(userId, thread, interaction),
    onInteractionResolved: (userId, interaction) =>
      push.notifyInteractionResolved(userId, interaction),
    onRunFinished: (userId, thread, run) => push.notifyRunFinished(userId, thread, run),
    onStatusUpdated: (userId, thread, status) => push.notifyRunProgress(userId, thread, status),
    onError: (err, context) => {
      pinoLogger.error({ err, context }, "orch harness error");
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "harness");
        scope.setTag("orch.context", context);
        Sentry.captureException(err);
      });
    },
  });
  harnessRef = harness;
  await harness.reconcileStaleState();

  let draining = false;

  const app = createOrchHttpApp({
    harness,
    pino: pinoLogger,
    allowedOrigins: ALLOWED_CORS_ORIGINS,
    isDraining: () => draining,
    vapidPublicKey: push.vapidPublicKey,
    isPublicPath: (path) => GATEWAY_PUBLIC_PATHS.has(path),
    authenticate: async (c) => {
      const user = await auth.authenticateHonoContext(c);
      Sentry.getIsolationScope().setUser({
        id: user.id,
        email: user.email ?? undefined,
        username: user.displayName ?? undefined,
      });
      return user;
    },
    verifyInteractionActionToken: (interactionId, token) =>
      auth.verifyInteractionActionToken(interactionId, token),
    onUnhandledError: (err, context) => {
      pinoLogger.error({ err, context }, "request error");
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "http");
        if (context) scope.setTag("orch.context", context);
        Sentry.captureException(err);
      });
    },
    getBudget: (userId) => budget.getStatus(userId),
    workspace: {
      async registerWorkspace(_userId, body) {
        const uri =
          body.workspaceUri?.startsWith(CLOUD_WORKSPACE_PREFIX)
            ? body.workspaceUri
            : `${CLOUD_WORKSPACE_PREFIX}${randomUUID()}`;
        const rawRepo = body.repoUrl?.trim() || null;
        const repoUrl = rawRepo ? validateGitRepoUrl(rawRepo) : null;
        return {
          workspaceUri: uri,
          label: body.label.trim() || DEFAULT_WORKSPACE_LABEL,
          repoUrl,
          lastUsedAt: new Date().toISOString(),
        };
      },
      afterWorkspaceRegistered(userId, saved, body) {
        if (body.initGit && !saved.repoUrl) {
          void resolveUserSandbox(userId, saved.workspaceUri, true).catch((err) => {
            pinoLogger.warn(
              { err, userId, uri: saved.workspaceUri },
              "failed to pre-init git workspace",
            );
          });
        }
      },
      async warmWorkspace(userId, workspaceUri) {
        await resolveUserSandbox(userId, workspaceUri);
      },
      async deleteWorkspace(userId, workspaceUri, sandboxId) {
        await e2b.killSandbox(userId, workspaceUri, sandboxId);
      },
      async resolveDriver(userId, workspaceUri) {
        return makeDriver(userId, workspaceUri);
      },
    },
    mountPublicRoutes: (hono) => mountGatewayPublicRoutes(hono, { auth, gateways, push }),
    mountAuthedRoutes: (hono) => mountGatewayAuthedRoutes(hono, { auth, gateways, push }),
  });

  const server = createServer(getRequestListener(app.fetch));
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 0;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
  });

  server.on("upgrade", async (req, socket, head) => {
    try {
      if (draining) throw OrchError.unavailable("Server is restarting");
      const origin = req.headers.origin?.trim();
      if (origin && !ALLOWED_ORIGIN_SET.has(origin)) {
        throw OrchError.forbidden("Origin not allowed");
      }

      let url: URL;
      try {
        url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      } catch {
        throw OrchError.badRequest("Invalid WebSocket request URL");
      }
      const authHeader = req.headers.authorization;

      const user = authHeader
        ? await auth.verifyBearerToken(authHeader)
        : await auth.authenticateCookieValue(
            readCookieFromHeader(req.headers.cookie, SESSION_COOKIE_NAME),
          );

      if (url.pathname !== "/v1/terminal/ws") {
        throw OrchError.notFound("WebSocket endpoint not found");
      }

      const workspaceUri =
        url.searchParams.get("workspaceUri")?.trim() || CLOUD_DEFAULT_WORKSPACE;
      const clampInt = (raw: string | null, fallback: number, min: number, max: number) => {
        const parsed = raw ? Number.parseInt(raw, 10) : fallback;
        const value = Number.isFinite(parsed) ? parsed : fallback;
        return Math.min(max, Math.max(min, value));
      };
      const cols = clampInt(url.searchParams.get("cols"), 80, TERMINAL_MIN_COLS, TERMINAL_MAX_COLS);
      const rows = clampInt(url.searchParams.get("rows"), 24, TERMINAL_MIN_ROWS, TERMINAL_MAX_ROWS);

      const sandbox = await resolveUserSandbox(user.id, workspaceUri);
      if (socket.destroyed || draining) {
        socket.destroy();
        return;
      }

      const tKey = terminalKey(user.id, workspaceUri);

      wss.handleUpgrade(req, socket, head, async (ws) => {
        activeTerminals.set(tKey, (activeTerminals.get(tKey) ?? 0) + 1);
        let cleanedUp = false;
        let alive = true;
        const heartbeat = setInterval(() => {
          if (!alive) {
            ws.terminate();
            return;
          }
          alive = false;
          if (ws.readyState === WebSocket.OPEN) ws.ping();
        }, WS_HEARTBEAT_MS);
        heartbeat.unref();

        ws.on("pong", () => {
          alive = true;
        });

        const releaseTerminal = () => {
          clearInterval(heartbeat);
          if (cleanedUp) return;
          cleanedUp = true;
          const prev = activeTerminals.get(tKey) ?? 1;
          if (prev <= 1) activeTerminals.delete(tKey);
          else activeTerminals.set(tKey, prev - 1);
        };

        ws.on("error", (err) => {
          pinoLogger.warn({ err }, "terminal websocket error");
          Sentry.withScope((scope) => {
            scope.setUser({
              id: user.id,
              email: user.email ?? undefined,
              username: user.displayName ?? undefined,
            });
            scope.setTag("orch.area", "terminal");
            scope.setTag("orch.action", "ws_error");
            Sentry.captureException(err);
          });
          releaseTerminal();
        });

        try {
          const handle = await sandbox.pty.create({
            user: SANDBOX_USER,
            cols,
            rows,
            cwd: E2B_WORKSPACE_ROOT,
            timeoutMs: 0,
            envs: { TERM: "xterm-256color" },
            onData(chunk) {
              if (ws.readyState !== WebSocket.OPEN) return;
              if (ws.bufferedAmount > MAX_WS_BUFFERED_BYTES) {
                ws.close(1009, "Terminal output buffer exceeded");
                return;
              }
              ws.send(chunk);
            },
          });

          void handle
            .wait()
            .then((res) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: "exit", code: res.exitCode ?? 0 }));
                ws.close(1000, "PTY exited");
              }
            })
            .catch(() => undefined);

          ws.on("message", async (msg, isBinary) => {
            try {
              if (isBinary) {
                await sandbox.pty.sendInput(handle.pid, new Uint8Array(msg as Buffer));
                return;
              }
              let parsed: unknown;
              try {
                parsed = JSON.parse(msg.toString());
              } catch {
                ws.close(1003, "Expected JSON terminal control frame");
                return;
              }
              const frame = TerminalClientFrameSchema.safeParse(parsed);
              if (!frame.success) {
                ws.close(1003, "Invalid terminal control frame");
                return;
              }
              if (frame.data.type === "resize") {
                await sandbox.pty.resize(handle.pid, {
                  cols: frame.data.cols,
                  rows: frame.data.rows,
                });
              }
            } catch (err) {
              pinoLogger.warn({ err }, "terminal message handler error");
              if (ws.readyState === WebSocket.OPEN) {
                ws.close(1011, "Terminal I/O failed");
              }
            }
          });

          ws.on("close", () => {
            releaseTerminal();
            void sandbox.pty.kill(handle.pid).catch(() => undefined);
          });
        } catch (err) {
          releaseTerminal();
          pinoLogger.error({ err }, "failed to create E2B PTY");
          Sentry.withScope((scope) => {
            scope.setUser({
              id: user.id,
              email: user.email ?? undefined,
              username: user.displayName ?? undefined,
            });
            scope.setTag("orch.area", "terminal");
            scope.setTag("orch.action", "pty_create");
            Sentry.captureException(err);
          });
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1011, "Failed to open terminal");
          }
        }
      });
    } catch (err) {
      const status = err instanceof OrchError ? err.status : 500;
      if (!(err instanceof OrchError) || err.reportable) {
        pinoLogger.error({ err }, "websocket upgrade error");
        Sentry.withScope((scope) => {
          scope.setTag("orch.area", "terminal");
          scope.setTag("orch.action", "ws_upgrade");
          Sentry.captureException(err);
        });
      }
      if (!socket.destroyed) {
        socket.write(`HTTP/1.1 ${httpStatusLine(status)}\r\n\r\n`);
        socket.destroy();
      }
    }
  });

  if (process.env.NOTIFY_SOCKET) {
    const intervalMs = sdNotify.watchdogInterval();
    if (intervalMs > 0) {
      sdNotify.startWatchdogMode(Math.max(5_000, Math.floor(intervalMs / 2)));
    }
  }

  server.listen(config.port, "0.0.0.0", () => {
    pinoLogger.info({ port: config.port, node: process.version }, "orch-cloud listening");
    if (process.env.NOTIFY_SOCKET) sdNotify.ready();
  });

  const shutdown = async (sig: string) => {
    if (draining) return;
    draining = true;
    if (process.env.NOTIFY_SOCKET) {
      sdNotify.stopWatchdogMode();
      sdNotify.stopping(process.pid);
    }
    pinoLogger.info({ signal: sig }, "draining orch-cloud");
    await Promise.race([
      harness.disposeAll().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
    ]);
    await e2b.pauseAllActive().catch(() => undefined);
    await Promise.race([
      new Promise<void>((resolve) => server.close(() => resolve())),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
    ]);
    await storage.close().catch(() => undefined);
    await Sentry.flush(2000).catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch(async (err) => {
  pinoLogger.fatal({ err }, "fatal startup error");
  Sentry.captureException(err);
  await Sentry.flush(2000).catch(() => undefined);
  process.exit(1);
});
