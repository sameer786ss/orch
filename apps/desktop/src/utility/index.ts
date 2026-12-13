import { getRequestListener } from "@hono/node-server";
import { createOrchClient, toOrchHttpError } from "@orch/api-client";
import {
  LocalFsUploadStore,
  OrchError,
  OrchHost,
  UserEventHub,
  createNodeSqliteDrizzle,
  createOrchApp,
  createSqliteRepository,
  initLocalGitRepo,
  listLocalWorkspaceFiles,
  migrateSqlite,
  readLocalFileBytes,
  readLocalFileContent,
  searchLocalWorkspaceFiles,
  type OrchRepository,
} from "@orch/core";
import {
  DEFAULT_CLOUD_API_URL,
  LOCAL_SCRATCH_WORKSPACE,
  SKIP_DIRS,
  TerminalClientFrameSchema,
  scrubSecretText,
  type DesktopAuthTokens,
  type WsTicketResponseDto,
} from "@orch/protocol";
import { wsTicketRoute } from "@orch/protocol/routes";
import chokidar, { type FSWatcher } from "chokidar";
import fixPath from "fix-path";
import * as pty from "node-pty";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

fixPath();

function reportUtilityError(
  err: unknown,
  context: string,
  extra?: Record<string, unknown>,
): void {
  console.error(`[orch-utility] ${context}:`, err);
  const errorObj = err instanceof Error ? err : new Error(String(err));
  try {
    process.parentPort.postMessage({
      type: "sentry-error",
      context,
      name: errorObj.name || "Error",
      message: scrubSecretText(errorObj.message || "Utility process error"),
      stack: errorObj.stack ? scrubSecretText(errorObj.stack) : undefined,
      extra,
    });
  } catch {
    // Parent port may already be closed during shutdown
  }
}

process.on("uncaughtException", (err) => {
  reportUtilityError(err, "uncaughtException");
});

process.on("unhandledRejection", (reason) => {
  reportUtilityError(reason, "unhandledRejection");
});

const LOCAL_WS_TICKET_TTL_MS = 60_000;
const WS_HEARTBEAT_MS = 25_000;
const LOCAL_ALLOWED_ORIGINS = [
  "orch://app",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:1420",
  "http://127.0.0.1:1420",
] as const;

interface InitConfig {
  dbPath: string;
  uploadsDir: string;
  scratchDir: string;
  migrationsDir: string;
  cloudApiUrl: string;
  localToken: string;
  tokens: DesktopAuthTokens | null;
}

class LocalUtilityServer {
  private repo!: OrchRepository;
  private host!: OrchHost;
  private events!: UserEventHub;
  private uploads!: LocalFsUploadStore;
  private cloudClient!: ReturnType<typeof createOrchClient>;
  private db!: DatabaseSync;
  private server: Server | null = null;
  private wss: WebSocketServer | null = null;
  private scratchDir!: string;
  private cloudApiUrl = DEFAULT_CLOUD_API_URL;
  private localToken = "";
  private tokens: DesktopAuthTokens | null = null;
  private draining = false;
  private initialized = false;
  private refreshSeq = 0;
  private readonly pendingRefreshes = new Map<
    number,
    { resolve: (tokens: DesktopAuthTokens | null) => void; timer: NodeJS.Timeout }
  >();
  private readonly wsTickets = new Map<string, { workspaceUri: string; exp: number }>();
  private readonly ptys = new Map<string, pty.IPty>();
  private readonly watchers = new Map<
    string,
    {
      refCount: number;
      watcher: FSWatcher;
      pending: Set<string>;
      timer: NodeJS.Timeout | null;
    }
  >();

  async init(cfg: InitConfig): Promise<void> {
    this.scratchDir = cfg.scratchDir;
    this.cloudApiUrl = cfg.cloudApiUrl.replace(/\/+$/, "");
    this.localToken = cfg.localToken;
    this.tokens = cfg.tokens;

    if (this.initialized) return;
    this.initialized = true;

    mkdirSync(path.dirname(cfg.dbPath), { recursive: true });
    mkdirSync(cfg.uploadsDir, { recursive: true });
    mkdirSync(this.scratchDir, { recursive: true });

    this.db = new DatabaseSync(cfg.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    const orm = createNodeSqliteDrizzle(this.db);
    await migrateSqlite(orm, this.db, cfg.migrationsDir);

    this.cloudClient = createOrchClient({
      baseUrl: this.cloudApiUrl,
      getToken: () => this.requireFreshToken(),
    });

    this.events = new UserEventHub();
    this.uploads = new LocalFsUploadStore(cfg.uploadsDir);
    this.repo = createSqliteRepository(
      orm,
      (sessionId) => this.host?.isRunning(sessionId) ?? false,
    );

    this.host = new OrchHost({
      repo: this.repo,
      events: this.events,
      uploads: this.uploads,
      agentDir: path.join(path.dirname(cfg.dbPath), "pi-agent"),
      getNvidiaApiConfig: async () => ({
        baseUrl: `${this.cloudApiUrl}/v1/gateway`,
        apiKey: await this.requireFreshToken(),
      }),
      resolveWorkspace: async (_userId, workspaceUri) => {
        const cwd = this.resolveCwd(workspaceUri);
        mkdirSync(cwd, { recursive: true });
        return { cwd, isRemote: false };
      },
      getCustomToolDeps: () => ({
        webSearch: async (args, signal) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/tools/web-search",
            { body: args, signal },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data;
        },
        composioSearch: async (args, signal) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/composio/search",
            { body: args, signal },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data;
        },
        composioExecute: async (args, signal) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/composio/execute",
            { body: args, signal },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data;
        },
      }),
      generateSessionTitle: async (_userId, promptText) => {
        const { data, error, response } = await this.cloudClient.POST(
          "/v1/utility/title",
          { body: { prompt: promptText } },
        );
        if (error || !data) throw this.wrapCloudError(error, response);
        return data.title;
      },
      onError: (err, context) => {
        reportUtilityError(err, `host:${context}`);
      },
    });

    this.startHttpServer();
  }

  setTokens(tokens: DesktopAuthTokens | null): void {
    this.tokens = tokens;
  }

  handleRefreshReply(requestId: number | undefined, tokens: DesktopAuthTokens | null): void {
    this.tokens = tokens;
    if (typeof requestId !== "number") return;
    const pending = this.pendingRefreshes.get(requestId);
    if (!pending) return;
    this.pendingRefreshes.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(tokens);
  }

  private wrapCloudError(error: unknown, response: Response): OrchError {
    const httpErr = toOrchHttpError(response.status, error);
    return new OrchError(httpErr.status, httpErr.code, httpErr.message);
  }

  private verifyLocalToken(rawHeaderOrToken: string): boolean {
    const token = rawHeaderOrToken.replace(/^Bearer\s+/i, "").trim();
    if (!token || !this.localToken) return false;
    const a = Buffer.from(token, "utf8");
    const b = Buffer.from(this.localToken, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async requireFreshToken(): Promise<string> {
    if (!this.tokens) {
      throw OrchError.unauthenticated("Please sign in to use cloud models");
    }
    if (this.tokens.expiresAt - Date.now() >= 45_000) {
      return this.tokens.idToken;
    }

    const requestId = ++this.refreshSeq;
    const refreshed = await new Promise<DesktopAuthTokens | null>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRefreshes.delete(requestId);
        resolve(this.tokens);
      }, 15_000);
      timer.unref();
      this.pendingRefreshes.set(requestId, { resolve, timer });
      process.parentPort.postMessage({ type: "request-auth-refresh", requestId });
    });

    if (!refreshed?.idToken) {
      throw OrchError.unauthenticated("Session expired; please sign in again");
    }
    return refreshed.idToken;
  }

  private resolveCwd(workspaceUri: string): string {
    const trimmed = workspaceUri.trim();
    if (!trimmed || trimmed === LOCAL_SCRATCH_WORKSPACE || trimmed === "scratch") {
      return this.scratchDir;
    }
    if (trimmed.startsWith("file://")) {
      return fileURLToPath(trimmed);
    }
    if (trimmed.startsWith("local://")) {
      return path.resolve(trimmed.slice("local://".length));
    }
    return path.resolve(trimmed);
  }

  private issueLocalTerminalTicket(workspaceUri?: string): WsTicketResponseDto {
    const now = Date.now();
    for (const [k, v] of this.wsTickets) {
      if (v.exp <= now) this.wsTickets.delete(k);
    }
    const ticket = randomBytes(24).toString("base64url");
    this.wsTickets.set(ticket, {
      workspaceUri: workspaceUri || LOCAL_SCRATCH_WORKSPACE,
      exp: now + LOCAL_WS_TICKET_TTL_MS,
    });
    return {
      ticket,
      wsPath: `/v1/terminal/ws?ticket=${encodeURIComponent(ticket)}`,
      expiresInSecs: Math.floor(LOCAL_WS_TICKET_TTL_MS / 1000),
    };
  }

  private consumeLocalTerminalTicket(ticket: string): { workspaceUri: string } | null {
    const entry = this.wsTickets.get(ticket);
    if (!entry) return null;
    this.wsTickets.delete(ticket);
    if (entry.exp <= Date.now()) return null;
    return { workspaceUri: entry.workspaceUri };
  }

  private acquireWatcher(userId: string, workspaceUri: string): () => void {
    const trimmed = workspaceUri.trim();
    if (!trimmed || trimmed === LOCAL_SCRATCH_WORKSPACE) {
      return () => undefined;
    }
    const cwd = this.resolveCwd(trimmed);
    if (!existsSync(cwd)) {
      return () => undefined;
    }

    const existing = this.watchers.get(trimmed);
    if (existing) {
      existing.refCount += 1;
      return () => this.releaseWatcher(trimmed);
    }

    const pending = new Set<string>();
    const state: {
      refCount: number;
      watcher: FSWatcher;
      pending: Set<string>;
      timer: NodeJS.Timeout | null;
    } = {
      refCount: 1,
      watcher: chokidar.watch(cwd, {
        ignoreInitial: true,
        ignored: (filePath: string) =>
          filePath.split(/[/\\]/).some((seg) => SKIP_DIRS.has(seg)),
      }),
      pending,
      timer: null,
    };

    state.watcher.on("all", (_evName, changedPath) => {
      const rel = path.relative(cwd, changedPath).split(path.sep).join("/");
      pending.add(rel || ".");
      if (state.timer) clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        const paths = Array.from(pending.values());
        pending.clear();
        this.events.publishUser(userId, {
          type: "workspace_files_changed",
          workspaceUri: trimmed,
          paths,
        });
      }, 250);
      state.timer.unref();
    });

    state.watcher.on("error", (err) => {
      reportUtilityError(err, "watcher", { workspaceUri: trimmed });
    });

    this.watchers.set(trimmed, state);
    return () => this.releaseWatcher(trimmed);
  }

  private releaseWatcher(workspaceUri: string): void {
    const entry = this.watchers.get(workspaceUri);
    if (!entry) return;
    entry.refCount -= 1;
    if (entry.refCount > 0) return;
    this.watchers.delete(workspaceUri);
    if (entry.timer) clearTimeout(entry.timer);
    void entry.watcher.close().catch(() => undefined);
  }

  private startHttpServer(): void {
    const app = createOrchApp({
      repo: this.repo,
      host: this.host,
      events: this.events,
      uploads: this.uploads,
      allowedOrigins: LOCAL_ALLOWED_ORIGINS,
      isDraining: () => this.draining,
      onUnhandledError: (err, context) => {
        reportUtilityError(err, context ? `http:${context}` : "http:unhandled");
      },
      authenticate: async (c) => {
        if (!this.verifyLocalToken(c.req.header("authorization") || "")) {
          return null;
        }
        return this.tokens?.user ?? null;
      },
      getBudget: async () => {
        const { data, error, response } = await this.cloudClient.GET("/v1/budget");
        if (error || !data) throw this.wrapCloudError(error, response);
        return data;
      },
      workspace: {
        createProject: async (_userId, body) => {
          const resolved = body.workspaceUri
            ? this.resolveCwd(body.workspaceUri)
            : path.join(
                this.scratchDir,
                body.name.trim().replace(/[^a-zA-Z0-9._-]/g, "_") || randomUUID(),
              );
          mkdirSync(resolved, { recursive: true });
          if (body.initGit && !existsSync(path.join(resolved, ".git"))) {
            await initLocalGitRepo(resolved);
          }
          return {
            id: randomUUID(),
            name: body.name.trim(),
            workspaceUri: resolved,
            repoUrl: body.repoUrl ?? null,
          };
        },
        listFiles: async (_userId, workspaceUri, dir) =>
          listLocalWorkspaceFiles(this.resolveCwd(workspaceUri), dir),
        readFileContent: async (_userId, workspaceUri, filePath) =>
          readLocalFileContent(this.resolveCwd(workspaceUri), filePath),
        readFileBytes: async (_userId, workspaceUri, filePath) =>
          readLocalFileBytes(this.resolveCwd(workspaceUri), filePath),
        searchFiles: async (_userId, workspaceUri, query) =>
          searchLocalWorkspaceFiles(this.resolveCwd(workspaceUri), query),
      },
      integrations: {
        webSearch: async (args, signal) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/tools/web-search",
            { body: args, signal },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data;
        },
        listToolkits: async () => {
          const { data, error, response } = await this.cloudClient.GET(
            "/v1/composio/toolkits",
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data.toolkits;
        },
        searchTools: async (_userId, query, toolkit, limit, signal) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/composio/search",
            { body: { query, toolkit, limit }, signal },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data.tools;
        },
        executeTool: async (_userId, slug, args, signal) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/composio/execute",
            { body: { slug, arguments: args ?? {} }, signal },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return {
            successful: data.successful,
            data: data.data ?? null,
            error: data.error ?? null,
          };
        },
        connectToolkit: async (_userId, toolkit, callbackUrl) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/composio/connect",
            { body: { toolkit, callbackUrl } },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data;
        },
        disconnectConnection: async (_userId, id) => {
          const { error, response } = await this.cloudClient.DELETE(
            "/v1/composio/connections/{id}",
            { params: { path: { id } } },
          );
          if (error) throw this.wrapCloudError(error, response);
        },
        generateTitle: async (_userId, prompt) => {
          const { data, error, response } = await this.cloudClient.POST(
            "/v1/utility/title",
            { body: { prompt } },
          );
          if (error || !data) throw this.wrapCloudError(error, response);
          return data.title;
        },
      },
      mountAuthedRoutes: (authedApp) => {
        authedApp.openapi(wsTicketRoute, (c) => {
          const body = c.req.valid("json");
          if (body.purpose !== "terminal") {
            throw OrchError.badRequest("Local desktop server only issues terminal tickets");
          }
          const ticket = this.issueLocalTerminalTicket(body.workspaceUri);
          return c.json(ticket, 200);
        });
      },
      onUserEventsSubscribe: (userId, workspaceUri) =>
        workspaceUri ? this.acquireWatcher(userId, workspaceUri) : () => undefined,
    });

    const server = createServer(getRequestListener(app.fetch));
    server.requestTimeout = 0;
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: 2 * 1024 * 1024,
      perMessageDeflate: false,
    });
    this.server = server;
    this.wss = wss;

    server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (url.pathname !== "/v1/terminal/ws") {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }

      const ticket = url.searchParams.get("ticket");
      const consumed = ticket ? this.consumeLocalTerminalTicket(ticket) : null;
      if (!consumed) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      const cols = Math.max(
        20,
        Number.parseInt(url.searchParams.get("cols") || "80", 10) || 80,
      );
      const rows = Math.max(
        10,
        Number.parseInt(url.searchParams.get("rows") || "24", 10) || 24,
      );

      wss.handleUpgrade(req, socket, head, (ws) => {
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

        try {
          const cwd = this.resolveCwd(consumed.workspaceUri);
          mkdirSync(cwd, { recursive: true });
          const shell =
            process.platform === "win32"
              ? process.env.COMSPEC || "powershell.exe"
              : process.env.SHELL ||
                (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
          const shellArgs = process.platform === "win32" ? [] : ["-l"];
          const termId = randomUUID();
          const term = pty.spawn(shell, shellArgs, {
            name: "xterm-256color",
            cols,
            rows,
            cwd,
            env: { ...process.env, TERM: "xterm-256color" } as Record<string, string>,
          });
          this.ptys.set(termId, term);

          term.onData((data) => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(Buffer.from(data, "utf8"));
            }
          });

          term.onExit((ev) => {
            clearInterval(heartbeat);
            this.ptys.delete(termId);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: "exit",
                  exitCode: ev.exitCode,
                }),
              );
              ws.close(1000, "Process exited");
            }
          });

          ws.on("message", (msg, isBinary) => {
            if (isBinary) {
              term.write((msg as Buffer).toString("utf8"));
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
              term.resize(Math.max(20, frame.data.cols), Math.max(10, frame.data.rows));
            }
          });

          ws.on("close", () => {
            clearInterval(heartbeat);
            this.ptys.delete(termId);
            try {
              term.kill();
            } catch {
              // ignore
            }
          });
        } catch (err) {
          reportUtilityError(err, "terminal:spawn", { workspaceUri: consumed.workspaceUri });
          clearInterval(heartbeat);
          ws.close(1011, "Failed to open local terminal");
        }
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo | null;
      if (addr) {
        process.parentPort.postMessage({ type: "server-ready", port: addr.port });
      }
    });
  }

  async shutdown(): Promise<void> {
    this.draining = true;
    for (const pending of this.pendingRefreshes.values()) {
      clearTimeout(pending.timer);
      pending.resolve(this.tokens);
    }
    this.pendingRefreshes.clear();

    for (const term of this.ptys.values()) {
      try {
        term.kill();
      } catch {
        // ignore
      }
    }
    this.ptys.clear();
    for (const w of this.watchers.values()) {
      if (w.timer) clearTimeout(w.timer);
      await w.watcher.close().catch(() => undefined);
    }
    this.watchers.clear();
    await this.host?.disposeAll().catch(() => undefined);
    this.wss?.close();
    this.server?.close();
    this.db?.close();
  }
}

const service = new LocalUtilityServer();

process.parentPort.on("message", (event) => {
  const data = event.data as
    | ({ type: "init" } & InitConfig)
    | { type: "auth-tokens"; tokens: DesktopAuthTokens | null }
    | { type: "auth-tokens-reply"; requestId?: number; tokens: DesktopAuthTokens | null }
    | { type: "shutdown" };

  if (data.type === "init") {
    void service.init(data).catch((err) => {
      reportUtilityError(err, "init");
      process.exit(1);
    });
  } else if (data.type === "auth-tokens") {
    service.setTokens(data.tokens);
  } else if (data.type === "auth-tokens-reply") {
    service.handleRefreshReply(data.requestId, data.tokens);
  } else if (data.type === "shutdown") {
    void service.shutdown().finally(() => process.exit(0));
  }
});
