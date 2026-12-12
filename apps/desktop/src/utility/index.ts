import { getRequestListener } from "@hono/node-server";
import {
  LocalFsUploadStore,
  OrchError,
  OrchHost,
  UserEventHub,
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
  MONTHLY_BUDGET_USD,
  SKIP_DIRS,
  type BudgetStatusDto,
  type ComposioConnectRequestDto,
  type ComposioToolkitDto,
  type ComposioToolDto,
  type DesktopAuthTokens,
} from "@orch/protocol";
import Database from "better-sqlite3";
import chokidar, { type FSWatcher } from "chokidar";
import { drizzle } from "drizzle-orm/better-sqlite3";
import fixPath from "fix-path";
import * as pty from "node-pty";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";

fixPath();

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
  private db!: Database.Database;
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

  init(cfg: InitConfig): void {
    this.scratchDir = cfg.scratchDir;
    this.cloudApiUrl = cfg.cloudApiUrl.replace(/\/+$/, "");
    this.localToken = cfg.localToken;
    this.tokens = cfg.tokens;

    if (this.initialized) return;
    this.initialized = true;

    mkdirSync(path.dirname(cfg.dbPath), { recursive: true });
    mkdirSync(cfg.uploadsDir, { recursive: true });
    mkdirSync(this.scratchDir, { recursive: true });

    this.db = new Database(cfg.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    const orm = drizzle(this.db);
    migrateSqlite(orm, cfg.migrationsDir);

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
        webSearch: (args) => this.callCloudJson("/v1/tools/web-search", args),
        composioSearch: (args) => this.callCloudJson("/v1/composio/search", args),
        composioExecute: (args) => this.callCloudJson("/v1/composio/execute", args),
      }),
      generateSessionTitle: async (_userId, promptText) => {
        const res = await this.callCloudJson<{ title?: string }>(
          "/v1/utility/title",
          { prompt: promptText },
        ).catch(() => null);
        return res?.title ?? null;
      },
      onError: (err, context) => {
        console.error(`[orch-utility] ${context}:`, err);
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

  private currentUser() {
    return (
      this.tokens?.user ?? {
        id: "local-user",
        email: null,
        displayName: "Local User",
        photoUrl: null,
        phoneNumber: null,
      }
    );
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

  private async callCloudJson<T = unknown>(
    apiPath: string,
    body?: unknown,
    method: "GET" | "POST" | "DELETE" = body === undefined ? "GET" : "POST",
  ): Promise<T> {
    const token = await this.requireFreshToken();
    const resp = await fetch(`${this.cloudApiUrl}${apiPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const raw = await resp.text();
    if (!resp.ok) {
      let msg = `Cloud request failed (${resp.status})`;
      try {
        const parsed = JSON.parse(raw) as { error?: string };
        if (parsed.error) msg = parsed.error;
      } catch {
        if (raw) msg = raw;
      }
      throw new OrchError(resp.status, "CLOUD_ERROR", msg);
    }
    return JSON.parse(raw) as T;
  }

  private resolveCwd(workspaceUri: string): string {
    const trimmed = workspaceUri.trim();
    if (!trimmed || trimmed === LOCAL_SCRATCH_WORKSPACE || trimmed === "scratch") {
      return this.scratchDir;
    }
    if (trimmed.startsWith("file://")) {
      return decodeURIComponent(new URL(trimmed).pathname);
    }
    if (trimmed.startsWith("local://")) {
      return path.resolve(trimmed.slice("local://".length));
    }
    return path.resolve(trimmed);
  }

  private acquireWatcher(workspaceUri: string): () => void {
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
        this.events.publishUser(this.currentUser().id, {
          type: "workspace_files_changed",
          workspaceUri: trimmed,
          paths,
        });
      }, 250);
      state.timer.unref();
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
      isDraining: () => this.draining,
      authenticate: async (c) => {
        if (!this.verifyLocalToken(c.req.header("authorization") || "")) {
          return null;
        }
        return this.currentUser();
      },
      getBudget: async () => {
        const fallback: BudgetStatusDto = {
          monthStart: `${new Date().toISOString().slice(0, 7)}-01`,
          spentUsd: 0,
          limitUsd: MONTHLY_BUDGET_USD,
          remainingUsd: MONTHLY_BUDGET_USD,
          exceeded: false,
        };
        if (!this.tokens) return fallback;
        return this.callCloudJson<BudgetStatusDto>("/v1/budget").catch(
          () => fallback,
        );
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
        webSearch: (args) => this.callCloudJson("/v1/tools/web-search", args),
        listToolkits: async () => {
          const res = await this.callCloudJson<{ toolkits: ComposioToolkitDto[] }>(
            "/v1/composio/toolkits",
          );
          return res.toolkits;
        },
        searchTools: async (_userId, query, toolkit, limit) => {
          const res = await this.callCloudJson<{ tools: ComposioToolDto[] }>(
            "/v1/composio/search",
            { query, toolkit, limit },
          );
          return res.tools;
        },
        executeTool: (_userId, slug, args) =>
          this.callCloudJson("/v1/composio/execute", { slug, arguments: args ?? {} }),
        connectToolkit: (_userId, toolkit, callbackUrl) =>
          this.callCloudJson("/v1/composio/connect", {
            toolkit,
            callbackUrl,
          } satisfies ComposioConnectRequestDto),
        disconnectConnection: (_userId, id) =>
          this.callCloudJson<void>(
            `/v1/composio/connections/${encodeURIComponent(id)}`,
            undefined,
            "DELETE",
          ),
        generateTitle: async (_userId, prompt) => {
          const res = await this.callCloudJson<{ title?: string }>(
            "/v1/utility/title",
            { prompt },
          ).catch(() => null);
          return res?.title ?? "";
        },
      },
      onUserEventsSubscribe: (_userId, workspaceUri) =>
        workspaceUri ? this.acquireWatcher(workspaceUri) : () => undefined,
    });

    const server = createServer(getRequestListener(app.fetch));
    const wss = new WebSocketServer({ noServer: true });
    this.server = server;
    this.wss = wss;

    server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const token =
        req.headers.authorization || url.searchParams.get("token") || "";
      if (!this.verifyLocalToken(token)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      if (url.pathname !== "/v1/terminal/ws") {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }

      const workspaceUri =
        url.searchParams.get("workspaceUri") || LOCAL_SCRATCH_WORKSPACE;
      const cols = Math.max(
        20,
        Number.parseInt(url.searchParams.get("cols") || "80", 10) || 80,
      );
      const rows = Math.max(
        10,
        Number.parseInt(url.searchParams.get("rows") || "24", 10) || 24,
      );

      wss.handleUpgrade(req, socket, head, (ws) => {
        try {
          const cwd = this.resolveCwd(workspaceUri);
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
              ws.send(data);
            }
          });

          term.onExit(() => {
            this.ptys.delete(termId);
            if (ws.readyState === WebSocket.OPEN) {
              ws.close(1000, "Process exited");
            }
          });

          ws.on("message", (msg, isBinary) => {
            if (!isBinary) {
              const text = msg.toString();
              try {
                const ctrl = JSON.parse(text) as {
                  type?: string;
                  cols?: number;
                  rows?: number;
                  data?: string;
                };
                if (ctrl.type === "resize" && ctrl.cols && ctrl.rows) {
                  term.resize(Math.max(20, ctrl.cols), Math.max(10, ctrl.rows));
                  return;
                }
                if (ctrl.type === "input" && typeof ctrl.data === "string") {
                  term.write(ctrl.data);
                  return;
                }
              } catch {
                term.write(text);
                return;
              }
            }
            term.write((msg as Buffer).toString("utf8"));
          });

          ws.on("close", () => {
            this.ptys.delete(termId);
            try {
              term.kill();
            } catch {
              // ignore
            }
          });
        } catch {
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
    service.init(data);
  } else if (data.type === "auth-tokens") {
    service.setTokens(data.tokens);
  } else if (data.type === "auth-tokens-reply") {
    service.handleRefreshReply(data.requestId, data.tokens);
  } else if (data.type === "shutdown") {
    void service.shutdown().finally(() => process.exit(0));
  }
});
