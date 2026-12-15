import "./instrument.ts";
import { getRequestListener } from "@hono/node-server";
import { PostgresStore } from "@mastra/pg";
import {
  OrchError,
  OrchRuntime,
  UserEventHub,
  createOrchLogger,
  createOrchPino,
} from "@orch/core";
import {
  CLOUD_SCRATCH_WORKSPACE,
  NVIDIA_BASE_URL,
  TerminalClientFrameSchema,
} from "@orch/protocol";
import * as Sentry from "@sentry/node";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createServer } from "node:http";
import { Pool } from "pg";
import sdNotify from "sd-notify";
import { WebSocket, WebSocketServer } from "ws";
import { CloudAuthService, SESSION_COOKIE_NAME } from "./auth.ts";
import { BudgetService } from "./budget.ts";
import { loadCloudConfig } from "./config.ts";
import { ensureCloudAuthTables } from "./db.ts";
import {
  CloudE2bManager,
  SANDBOX_USER,
  WORKSPACE_ROOT,
} from "./e2b.ts";
import { CloudGateways } from "./gateways.ts";
import { createCloudApp } from "./routes.ts";

const WS_HEARTBEAT_MS = 25_000;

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
  const mastraLogger = createOrchLogger("orch-cloud");
  const config = loadCloudConfig();

  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: 15,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
  });
  const storage = new PostgresStore({
    id: "orch-cloud-pg",
    pool,
  });
  await storage.init();
  await ensureCloudAuthTables(pool);

  const authDb = drizzle(pool);
  const events = new UserEventHub();
  const auth = new CloudAuthService(config, authDb);
  const budget = new BudgetService(authDb);
  const gateways = new CloudGateways(config, budget, events);

  const activeTerminals = new Map<string, number>();
  const terminalKey = (userId: string, workspaceUri: string) =>
    `${userId}::${workspaceUri}`;

  const e2b = new CloudE2bManager(config);
  let runtimeRef: OrchRuntime | null = null;

  e2b.setActiveCheck((userId, workspaceUri) => {
    const termActive = (activeTerminals.get(terminalKey(userId, workspaceUri)) ?? 0) > 0;
    if (termActive) return true;
    return runtimeRef?.isWorkspaceActiveSync(userId, workspaceUri) ?? false;
  });
  e2b.startSweep();

  const resolveUserSandbox = async (
    userId: string,
    workspaceUri: string,
    knownSandboxId?: string | null,
  ) => {
    const project = await runtimeRef?.getProjectByWorkspaceUri(userId, workspaceUri);
    const prevSandboxId =
      knownSandboxId !== undefined ? knownSandboxId : project?.sandboxId ?? null;
    const sandbox = await e2b.ensureSandbox(userId, workspaceUri, {
      repoUrl: project?.repoUrl ?? null,
      knownSandboxId: prevSandboxId,
    });
    if (sandbox.sandboxId && sandbox.sandboxId !== prevSandboxId) {
      await runtimeRef?.setWorkspaceSandboxId(userId, workspaceUri, sandbox.sandboxId);
    }
    return sandbox;
  };

  const runtime = new OrchRuntime({
    storage,
    logger: mastraLogger,
    events,
    defaultScratchWorkspace: CLOUD_SCRATCH_WORKSPACE,
    getNvidiaApiConfig: async () => ({
      baseUrl: NVIDIA_BASE_URL,
      apiKey: config.nvidiaApiKey,
    }),
    getGeminiOmApiKey: () => gateways.nextGeminiKey(),
    resolveWorkspace: async ({ userId, workspaceUri, knownSandboxId }) => {
      const sandbox = await resolveUserSandbox(userId, workspaceUri, knownSandboxId);
      const workspace = e2b.createMastraWorkspace(sandbox, {
        workspaceUri,
        onFileWritten: (relPath) => {
          events.publishUser(userId, {
            type: "workspace_files_changed",
            workspaceUri,
            paths: [relPath],
          });
        },
      });
      return { workspace, cwd: WORKSPACE_ROOT };
    },
    toolProviders: {
      webSearch: (args, signal) => gateways.webSearch(args, signal),
      composioSearch: (userId, args, signal) =>
        gateways.searchTools(userId, args.query, args.toolkit, args.limit, signal),
      composioExecute: (userId, args, signal) =>
        gateways.executeTool(userId, args.slug, args.arguments, signal),
    },
    listConnectedToolkits: async (userId) => {
      const toolkits = await gateways.listToolkits(userId);
      return toolkits.filter((t) => t.connected).map((t) => t.name);
    },
    checkBudgetBeforeRun: async (userId) => {
      await budget.assertAvailable(userId);
    },
    onTurnUsage: async (userId, _threadId, usage, modelId) => {
      const updated = await budget.recordUsage(userId, {
        input: usage.promptTokens,
        output: usage.completionTokens,
        modelId,
      });
      events.publishUser(userId, { type: "budget_updated", budget: updated });
    },
    onError: (err, context) => {
      pinoLogger.error({ err, context }, "orch runtime error");
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "runtime");
        scope.setTag("orch.context", context);
        Sentry.captureException(err);
      });
    },
  });
  runtimeRef = runtime;
  await runtime.init();

  let draining = false;

  const app = await createCloudApp({
    auth,
    budget,
    e2b,
    resolveUserSandbox,
    gateways,
    runtime,
    isDraining: () => draining,
    pino: pinoLogger,
  });

  const server = createServer(getRequestListener(app.fetch));
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 0;

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: false,
    handleProtocols: (protocols) =>
      protocols.has("orch-bearer") ? "orch-bearer" : false,
  });

  server.on("upgrade", async (req, socket, head) => {
    try {
      if (draining) {
        throw OrchError.unavailable("Server is restarting");
      }
      const origin = req.headers.origin?.trim();
      if (
        origin &&
        origin !== "https://code.orch.live" &&
        origin !== "https://orch.live" &&
        origin !== "orch://app"
      ) {
        throw OrchError.forbidden("Origin not allowed");
      }
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const subprotocols = (req.headers["sec-websocket-protocol"] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const bearerIdx = subprotocols.indexOf("orch-bearer");
      const subprotocolToken =
        bearerIdx >= 0 && subprotocols[bearerIdx + 1]
          ? subprotocols[bearerIdx + 1]!
          : undefined;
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

      if (url.pathname === "/v1/terminal/ws") {
        const workspaceUri =
          url.searchParams.get("workspaceUri")?.trim() || CLOUD_SCRATCH_WORKSPACE;
        const cols = Math.max(
          20,
          Number.parseInt(url.searchParams.get("cols") || "80", 10) || 80,
        );
        const rows = Math.max(
          10,
          Number.parseInt(url.searchParams.get("rows") || "24", 10) || 24,
        );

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
            if (ws.readyState === WebSocket.OPEN) {
              ws.ping();
            }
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
              cwd: WORKSPACE_ROOT,
              timeoutMs: 0,
              envs: { TERM: "xterm-256color" },
              onData(chunk) {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(chunk);
                }
              },
            });

            void handle
              .wait()
              .then((res) => {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(
                    JSON.stringify({
                      type: "exit",
                      code: res.exitCode ?? 0,
                    }),
                  );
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
            Sentry.withScope((scope) => {
              scope.setUser({ id: user.id });
              scope.setTag("orch.area", "terminal");
              scope.setTag("orch.action", "e2b_pty_create");
              scope.setExtra("workspaceUri", workspaceUri);
              Sentry.captureException(err);
            });
            if (ws.readyState === WebSocket.OPEN) {
              ws.close(1011, "Failed to open terminal");
            }
          }
        });
        return;
      }

      throw OrchError.notFound("WebSocket endpoint not found");
    } catch (err) {
      const status = err instanceof OrchError ? err.status : 500;
      if (status >= 500) {
        pinoLogger.error({ err }, "websocket upgrade error");
        Sentry.withScope((scope) => {
          scope.setTag("orch.area", "websocket");
          scope.setTag("orch.action", "upgrade");
          scope.setTag("http.status_code", String(status));
          Sentry.captureException(err);
        });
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
    if (process.env.NOTIFY_SOCKET) {
      sdNotify.ready();
    }
  });

  const shutdown = async (sig: string) => {
    if (draining) return;
    draining = true;
    if (process.env.NOTIFY_SOCKET) {
      sdNotify.stopWatchdogMode();
      sdNotify.stopping(process.pid);
    }
    pinoLogger.info({ signal: sig }, "draining orch-cloud");
    await runtime.disposeAll().catch(() => undefined);
    await e2b.pauseAllActive().catch(() => undefined);
    server.close();
    await storage.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    await Sentry.flush(2000).catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch(async (err) => {
  const logger = createOrchPino("orch-cloud");
  logger.fatal({ err }, "fatal startup error");
  Sentry.withScope((scope) => {
    scope.setLevel("fatal");
    scope.setTag("orch.area", "startup");
    scope.setTag("orch.action", "boot");
    Sentry.captureException(err);
  });
  await Sentry.flush(2000).catch(() => undefined);
  process.exit(1);
});
