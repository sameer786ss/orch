import "./instrument.ts";
import { getRequestListener } from "@hono/node-server";
import {
  OrchError,
  OrchHost,
  UserEventHub,
  createPgRepository,
  migratePg,
  type OrchRepository,
  type OrchUploadStore,
} from "@orch/core";
import {
  CLOUD_SCRATCH_WORKSPACE,
  NVIDIA_BASE_URL,
  TerminalClientFrameSchema,
} from "@orch/protocol";
import * as Sentry from "@sentry/node";
import { drizzle } from "drizzle-orm/postgres-js";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import postgres from "postgres";
import { WebSocket, WebSocketServer } from "ws";
import { CloudAuthService } from "./auth.ts";
import { BudgetService } from "./budget.ts";
import { loadCloudConfig } from "./config.ts";
import {
  CloudE2bManager,
  SANDBOX_USER,
  WORKSPACE_ROOT,
  resolveRemoteUploadKeyPath,
} from "./e2b.ts";
import { CloudGateways } from "./gateways.ts";
import { createCloudApp } from "./routes.ts";

const WS_HEARTBEAT_MS = 25_000;

function sdNotify(args: string[]): void {
  if (!process.env.NOTIFY_SOCKET) return;
  execFile("systemd-notify", args, (err) => {
    if (err) {
      // Non-fatal if running outside systemd
    }
  });
}

function startSystemdWatchdog(): NodeJS.Timeout | null {
  const rawUsec = process.env.WATCHDOG_USEC;
  if (!process.env.NOTIFY_SOCKET || !rawUsec) return null;
  const usec = Number.parseInt(rawUsec, 10);
  if (!Number.isFinite(usec) || usec <= 0) return null;
  const intervalMs = Math.max(5_000, Math.floor(usec / 2_000));
  const timer = setInterval(() => {
    sdNotify(["WATCHDOG=1"]);
  }, intervalMs);
  timer.unref();
  return timer;
}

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
  const logger = pino({
    level: process.env.LOG_LEVEL || "info",
  });
  const config = loadCloudConfig();

  const sql = postgres(config.databaseUrl, {
    max: 15,
    idle_timeout: 20,
    max_lifetime: 1800,
    connect_timeout: 10,
    prepare: true,
  });
  const db = drizzle(sql);
  const pgMigrationsDir = path.resolve(
    import.meta.dirname,
    import.meta.filename.endsWith(".ts")
      ? "../../../packages/core/drizzle/pg"
      : "drizzle/pg",
  );
  await migratePg(db, pgMigrationsDir);

  let hostRef: OrchHost | null = null;
  const repo: OrchRepository = createPgRepository(
    db,
    (sessionId) => hostRef?.isRunning(sessionId) ?? false,
  );

  const events = new UserEventHub();
  const auth = new CloudAuthService(config, db);
  const budget = new BudgetService(db);
  const activeTerminals = new Map<string, number>();
  const terminalKey = (userId: string, workspaceUri: string) =>
    `${userId}::${workspaceUri}`;

  const e2b = new CloudE2bManager(config);
  e2b.setActiveCheck(
    (userId, workspaceUri) =>
      (hostRef?.isWorkspaceRunning(userId, workspaceUri) ?? false) ||
      (activeTerminals.get(terminalKey(userId, workspaceUri)) ?? 0) > 0,
  );
  e2b.startSweep();

  const resolveUserSandbox = async (
    userId: string,
    workspaceUri: string,
    knownSandboxId?: string | null,
  ) => {
    const [project, dbSandboxId] = await Promise.all([
      repo.getProjectByWorkspaceUri(userId, workspaceUri),
      knownSandboxId !== undefined
        ? Promise.resolve(knownSandboxId)
        : repo.getWorkspaceSandboxId(userId, workspaceUri),
    ]);
    const sandbox = await e2b.ensureSandbox(userId, workspaceUri, {
      repoUrl: project?.repoUrl ?? null,
      knownSandboxId: dbSandboxId,
    });
    if (sandbox.sandboxId && sandbox.sandboxId !== dbSandboxId) {
      await repo.setWorkspaceSandboxId(userId, workspaceUri, sandbox.sandboxId);
    }
    return sandbox;
  };

  const uploads: OrchUploadStore = {
    save: async (userId, workspaceUri, sessionId, input) => {
      const sandbox = await resolveUserSandbox(userId, workspaceUri);
      return e2b.saveUpload(sandbox, sessionId, input);
    },
    read: async (userId, workspaceUri, key) => {
      const sandbox = await resolveUserSandbox(userId, workspaceUri);
      return e2b.readUpload(sandbox, key);
    },
    resolveAgentPath: async (_userId, _workspaceUri, key) =>
      resolveRemoteUploadKeyPath(key).fullPath,
    deleteSession: async (userId, workspaceUri, sessionId) => {
      const known = await repo.getWorkspaceSandboxId(userId, workspaceUri);
      if (!known) return;
      const sandbox = await resolveUserSandbox(userId, workspaceUri, known).catch(
        () => null,
      );
      if (sandbox) {
        await e2b.deleteSessionUploads(sandbox, sessionId);
      }
    },
  };

  const gateways = new CloudGateways(config, budget, events);

  const host = new OrchHost({
    repo,
    events,
    uploads,
    agentDir: path.join(os.tmpdir(), "orch-pi-agent"),
    getNvidiaApiConfig: async () => ({
      baseUrl: NVIDIA_BASE_URL,
      apiKey: config.nvidiaApiKey,
    }),
    resolveWorkspace: async (userId, workspaceUri, knownSandboxId) => {
      const sandbox = await resolveUserSandbox(userId, workspaceUri, knownSandboxId);
      return {
        cwd: WORKSPACE_ROOT,
        isRemote: true,
        sandboxId: sandbox.sandboxId,
        tools: e2b.createPiTools(sandbox),
      };
    },
    getCustomToolDeps: (userId) => ({
      webSearch: (args, signal) => gateways.webSearch(args, signal),
      composioSearch: (args, signal) =>
        gateways.searchTools(userId, args.query, args.toolkit, args.limit, signal),
      composioExecute: (args, signal) =>
        gateways.executeTool(userId, args.slug, args.arguments, signal),
    }),
    checkBudgetBeforeRun: async (userId) => {
      await budget.assertAvailable(userId);
    },
    onTurnUsage: async (userId, _sessionId, usage, modelId) => {
      const updated = await budget.recordUsage(userId, {
        input: usage.input,
        output: usage.output,
        costTotal: budget.computeCostUsd(usage, modelId),
        modelId,
      });
      events.publishUser(userId, { type: "budget_updated", budget: updated });
    },
    generateSessionTitle: async (_userId, promptText) =>
      gateways.generateTitle(promptText),
    onError: (err, context) => {
      logger.error({ err, context }, "orch-host error");
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "host");
        scope.setTag("orch.context", context);
        Sentry.captureException(err);
      });
    },
  });
  hostRef = host;

  let draining = false;

  const app = createCloudApp({
    config,
    auth,
    repo,
    budget,
    e2b,
    uploads,
    resolveUserSandbox,
    gateways,
    host,
    events,
    isDraining: () => draining,
    logger,
  });

  const server = createServer(getRequestListener(app.fetch));
  // Tune Node HTTP server for Caddy reverse proxy + long-lived SSE/WS streams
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
      const user = await auth.authenticateRequest({
        authorization: subprotocolToken
          ? `Bearer ${subprotocolToken}`
          : req.headers.authorization,
        cookie: req.headers.cookie,
      });

      if (url.pathname === "/v1/transcribe/ws") {
        wss.handleUpgrade(req, socket, head, (ws) => {
          gateways.connectAssemblyAiBridge(ws);
        });
        return;
      }

      if (url.pathname === "/v1/terminal/ws") {
        const workspaceUri =
          url.searchParams.get("workspaceUri")?.trim() || CLOUD_SCRATCH_WORKSPACE;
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
                      exitCode: res.exitCode ?? 0,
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
            logger.error({ err }, "failed to create E2B PTY");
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
        logger.error({ err }, "websocket upgrade error");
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

  const watchdogTimer = startSystemdWatchdog();

  server.listen(config.port, "0.0.0.0", () => {
    logger.info({ port: config.port, node: process.version }, "orch-cloud listening");
    sdNotify(["--ready"]);
  });

  const shutdown = async (sig: string) => {
    if (draining) return;
    draining = true;
    sdNotify(["STOPPING=1"]);
    if (watchdogTimer) clearInterval(watchdogTimer);
    logger.info({ signal: sig }, "draining orch-cloud");
    await host.disposeAll().catch(() => undefined);
    await e2b.pauseAllActive().catch(() => undefined);
    server.close();
    await sql.end({ timeout: 5 }).catch(() => undefined);
    await Sentry.flush(2000).catch(() => undefined);
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch(async (err) => {
  console.error("Fatal startup error:", err);
  Sentry.withScope((scope) => {
    scope.setLevel("fatal");
    scope.setTag("orch.area", "startup");
    scope.setTag("orch.action", "boot");
    Sentry.captureException(err);
  });
  await Sentry.flush(2000).catch(() => undefined);
  process.exit(1);
});
