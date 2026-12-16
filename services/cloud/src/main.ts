import "./instrument.ts";
import { getRequestListener } from "@hono/node-server";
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
  CLOUD_DEFAULT_WORKSPACE,
  CLOUD_WORKSPACE_PREFIX,
  DEFAULT_WORKSPACE_LABEL,
  GEMINI_OPENAI_BASE_URL,
  NVIDIA_BASE_URL,
  OrchError,
  TerminalClientFrameSchema,
  isBilledModel,
} from "@orch/protocol";
import { PostgresOrchStorage } from "@orch/storage/pg";
import * as Sentry from "@sentry/node";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Pool } from "pg";
import sdNotify from "sd-notify";
import { WebSocket, WebSocketServer } from "ws";
import { loadCloudConfig } from "./config.ts";

const WS_HEARTBEAT_MS = 25_000;
const LOCALHOST_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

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

async function main() {
  const pinoLogger = createOrchPino("orch-cloud");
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
  const auth = new CloudAuthService(
    { vertexProjectId: config.vertexProjectId, actionTokenSecret: config.actionTokenSecret },
    storage,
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
    (err, context) => {
      pinoLogger.error({ err, context }, "gateway error");
      Sentry.captureException(err);
    },
  );
  const push = new CloudPushService(
    {
      vapidPublicKey: config.vapidPublicKey,
      vapidPrivateKey: config.vapidPrivateKey,
      vapidSubject: config.vapidSubject,
    },
    storage,
    auth,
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

  const resolveUserSandbox = async (userId: string, workspaceUri: string) => {
    const ws = await storage.getWorkspace(userId, workspaceUri);
    const prevSandboxId = ws?.sandboxId ?? null;
    const sandbox = await e2b.ensureSandbox(userId, workspaceUri, {
      repoUrl: ws?.repoUrl ?? null,
      knownSandboxId: prevSandboxId,
    });
    if (sandbox.sandboxId && sandbox.sandboxId !== prevSandboxId) {
      await storage.setWorkspaceSandboxId(userId, workspaceUri, sandbox.sandboxId);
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
    allowedOrigins: [
      "https://code.orch.live",
      "https://orch.live",
      LOCALHOST_ORIGIN_RE,
    ],
    isDraining: () => draining,
    vapidPublicKey: push.vapidPublicKey,
    isPublicPath: (path) => GATEWAY_PUBLIC_PATHS.has(path),
    authenticate: async (c) => {
      const user = await auth.authenticateHonoContext(c);
      Sentry.setUser({ id: user.id });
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
        return {
          workspaceUri: uri,
          label: body.label.trim() || DEFAULT_WORKSPACE_LABEL,
          repoUrl: body.repoUrl?.trim() || null,
          lastUsedAt: new Date().toISOString(),
        };
      },
      async warmWorkspace(userId, workspaceUri) {
        await resolveUserSandbox(userId, workspaceUri);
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
    handleProtocols: (protocols) => (protocols.has("orch-bearer") ? "orch-bearer" : false),
  });

  server.on("upgrade", async (req, socket, head) => {
    try {
      if (draining) throw OrchError.unavailable("Server is restarting");
      const origin = req.headers.origin?.trim();
      if (origin && origin !== "https://code.orch.live" && origin !== "https://orch.live") {
        throw OrchError.forbidden("Origin not allowed");
      }

      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const subprotocols = (req.headers["sec-websocket-protocol"] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const bearerIdx = subprotocols.indexOf("orch-bearer");
      const subprotocolToken =
        bearerIdx >= 0 && subprotocols[bearerIdx + 1] ? subprotocols[bearerIdx + 1]! : undefined;
      const authHeader = subprotocolToken
        ? `Bearer ${subprotocolToken}`
        : req.headers.authorization;

      const user = authHeader
        ? await auth.verifyBearerToken(authHeader)
        : await auth.authenticateCookieValue(
            getCookie(
              {
                req: {
                  raw: new Request("http://localhost", {
                    headers: { cookie: req.headers.cookie || "" },
                  }),
                  header: (name: string) =>
                    name.toLowerCase() === "cookie" ? req.headers.cookie : undefined,
                },
              } as unknown as Context,
              SESSION_COOKIE_NAME,
            ),
          );

      if (url.pathname !== "/v1/terminal/ws") {
        throw OrchError.notFound("WebSocket endpoint not found");
      }

      const workspaceUri =
        url.searchParams.get("workspaceUri")?.trim() || CLOUD_DEFAULT_WORKSPACE;
      const cols = Math.max(20, Number.parseInt(url.searchParams.get("cols") || "80", 10) || 80);
      const rows = Math.max(10, Number.parseInt(url.searchParams.get("rows") || "24", 10) || 24);

      const sandbox = await resolveUserSandbox(user.id, workspaceUri);
      const tKey = terminalKey(user.id, workspaceUri);
      activeTerminals.set(tKey, (activeTerminals.get(tKey) ?? 0) + 1);

      wss.handleUpgrade(req, socket, head, async (ws) => {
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

        try {
          const handle = await sandbox.pty.create({
            user: SANDBOX_USER,
            cols,
            rows,
            cwd: E2B_WORKSPACE_ROOT,
            timeoutMs: 0,
            envs: { TERM: "xterm-256color" },
            onData(chunk) {
              if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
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
          });

          ws.on("close", () => {
            releaseTerminal();
            void sandbox.pty.kill(handle.pid).catch(() => undefined);
          });
        } catch (err) {
          releaseTerminal();
          pinoLogger.error({ err }, "failed to create E2B PTY");
          Sentry.captureException(err);
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(1011, "Failed to open terminal");
          }
        }
      });
    } catch (err) {
      const status = err instanceof OrchError ? err.status : 500;
      if (status >= 500) {
        pinoLogger.error({ err }, "websocket upgrade error");
        Sentry.captureException(err);
      }
      socket.write(`HTTP/1.1 ${httpStatusLine(status)}\r\n\r\n`);
      socket.destroy();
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
    await harness.disposeAll().catch(() => undefined);
    await e2b.pauseAllActive().catch(() => undefined);
    server.close();
    await storage.close().catch(() => undefined);
    await Sentry.flush(2000).catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch(async (err) => {
  const logger = createOrchPino("orch-cloud");
  logger.fatal({ err }, "fatal startup error");
  Sentry.captureException(err);
  await Sentry.flush(2000).catch(() => undefined);
  process.exit(1);
});
