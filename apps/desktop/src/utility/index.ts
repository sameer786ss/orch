import { createOrchClient, toOrchHttpError } from "@orch/api-client";
import {
  LocalFsUploadStore,
  OrchError,
  OrchHost,
  UserEventHub,
  createNodeSqliteDrizzle,
  createOrchApp,
  createSqliteRepository,
  getPowerShellConfig,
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
  scrubSecretText,
  type DesktopAuthTokens,
} from "@orch/protocol";
import chokidar, { type FSWatcher } from "chokidar";
import fixPath from "fix-path";
import * as pty from "node-pty";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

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
  }
}

process.on("uncaughtException", (err) => {
  reportUtilityError(err, "uncaughtException");
});

process.on("unhandledRejection", (reason) => {
  reportUtilityError(reason, "unhandledRejection");
});

interface InitConfig {
  dbPath: string;
  uploadsDir: string;
  scratchDir: string;
  migrationsDir: string;
  cloudApiUrl: string;
  tokens: DesktopAuthTokens | null;
}

type UtilityPort = Electron.MessagePortMain;

type PortInboundMessage =
  | {
      kind: "http-request";
      id: string;
      method: string;
      url: string;
      headers: [string, string][];
      body?: ArrayBuffer | Uint8Array | null;
    }
  | { kind: "http-abort"; id: string }
  | { kind: "term-open"; termId: string; workspaceUri: string; cols: number; rows: number }
  | { kind: "term-write"; termId: string; data: string }
  | { kind: "term-resize"; termId: string; cols: number; rows: number }
  | { kind: "term-close"; termId: string };

class LocalUtilityService {
  private repo!: OrchRepository;
  private host!: OrchHost;
  private events!: UserEventHub;
  private uploads!: LocalFsUploadStore;
  private cloudClient!: ReturnType<typeof createOrchClient>;
  private db!: DatabaseSync;
  private app: ReturnType<typeof createOrchApp> | null = null;
  private activePort: UtilityPort | null = null;
  private scratchDir!: string;
  private cloudApiUrl = DEFAULT_CLOUD_API_URL;
  private tokens: DesktopAuthTokens | null = null;
  private draining = false;
  private initialized = false;
  private refreshSeq = 0;
  private readonly pendingRefreshes = new Map<
    number,
    { resolve: (tokens: DesktopAuthTokens | null) => void; timer: NodeJS.Timeout }
  >();
  private readonly activeRequests = new Map<
    string,
    { controller: AbortController; reader?: ReadableStreamDefaultReader<Uint8Array> }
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

  async init(cfg: InitConfig): Promise<void> {
    this.scratchDir = cfg.scratchDir;
    this.cloudApiUrl = cfg.cloudApiUrl.replace(/\/+$/, "");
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

    this.app = this.createApp();
    process.parentPort.postMessage({ type: "utility-ready" });
  }

  attachPort(port: UtilityPort): void {
    this.cleanupPortResources();
    if (this.activePort) {
      try {
        this.activePort.close();
      } catch {
      }
    }
    this.activePort = port;
    port.on("message", (event) => {
      this.handlePortMessage(port, event.data as PortInboundMessage);
    });
    port.on("close", () => {
      if (this.activePort === port) {
        this.activePort = null;
        this.cleanupPortResources();
      }
    });
    port.start();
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

  private cleanupPortResources(): void {
    for (const active of this.activeRequests.values()) {
      active.controller.abort();
      void active.reader?.cancel().catch(() => undefined);
    }
    this.activeRequests.clear();

    for (const term of this.ptys.values()) {
      try {
        term.kill();
      } catch {
      }
    }
    this.ptys.clear();
  }

  private handlePortMessage(port: UtilityPort, msg: PortInboundMessage): void {
    if (!msg || typeof msg !== "object") return;
    if (msg.kind === "http-request") {
      void this.handleHttpRequest(port, msg);
    } else if (msg.kind === "http-abort") {
      const entry = this.activeRequests.get(msg.id);
      if (entry) {
        this.activeRequests.delete(msg.id);
        entry.controller.abort();
        void entry.reader?.cancel().catch(() => undefined);
      }
    } else if (msg.kind === "term-open") {
      this.openTerminal(port, msg.termId, msg.workspaceUri, msg.cols, msg.rows);
    } else if (msg.kind === "term-write") {
      this.ptys.get(msg.termId)?.write(msg.data);
    } else if (msg.kind === "term-resize") {
      const term = this.ptys.get(msg.termId);
      if (term) {
        term.resize(Math.max(20, msg.cols), Math.max(10, msg.rows));
      }
    } else if (msg.kind === "term-close") {
      const term = this.ptys.get(msg.termId);
      if (term) {
        this.ptys.delete(msg.termId);
        try {
          term.kill();
        } catch {
        }
      }
    }
  }

  private async handleHttpRequest(
    port: UtilityPort,
    msg: Extract<PortInboundMessage, { kind: "http-request" }>,
  ): Promise<void> {
    if (!this.app) {
      port.postMessage({
        kind: "http-error",
        id: msg.id,
        message: "Utility service not initialized",
      });
      return;
    }

    const controller = new AbortController();
    const state: { controller: AbortController; reader?: ReadableStreamDefaultReader<Uint8Array> } = {
      controller,
    };
    this.activeRequests.set(msg.id, state);

    try {
      const hasReqBody =
        msg.method !== "GET" &&
        msg.method !== "HEAD" &&
        msg.body !== undefined &&
        msg.body !== null;
      const bodyBytes = hasReqBody
        ? msg.body instanceof Uint8Array
          ? msg.body
          : new Uint8Array(msg.body!)
        : undefined;

      const req = new Request(msg.url, {
        method: msg.method,
        headers: msg.headers,
        body: bodyBytes,
        signal: controller.signal,
      });

      const res = await this.app.fetch(req);
      if (controller.signal.aborted) return;

      const hasBody =
        res.body !== null &&
        msg.method !== "HEAD" &&
        res.status !== 204 &&
        res.status !== 304;

      port.postMessage({
        kind: "http-response",
        id: msg.id,
        status: res.status,
        statusText: res.statusText,
        headers: Array.from(res.headers.entries()),
        hasBody,
      });

      if (!hasBody || !res.body) {
        return;
      }

      const reader = res.body.getReader();
      state.reader = reader;

      while (true) {
        const { done, value } = await reader.read();
        if (done || controller.signal.aborted) break;
        if (value && value.byteLength > 0) {
          port.postMessage({
            kind: "http-chunk",
            id: msg.id,
            chunk: Uint8Array.from(value),
          });
        }
      }

      if (!controller.signal.aborted) {
        port.postMessage({ kind: "http-end", id: msg.id });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const message = err instanceof Error ? err.message : "Local request failed";
        port.postMessage({ kind: "http-error", id: msg.id, message });
      }
    } finally {
      this.activeRequests.delete(msg.id);
    }
  }

  private openTerminal(
    port: UtilityPort,
    termId: string,
    workspaceUri: string,
    cols: number,
    rows: number,
  ): void {
    const existing = this.ptys.get(termId);
    if (existing) {
      this.ptys.delete(termId);
      try {
        existing.kill();
      } catch {
      }
    }

    try {
      const cwd = this.resolveCwd(workspaceUri);
      mkdirSync(cwd, { recursive: true });
      const shell =
        process.platform === "win32"
          ? getPowerShellConfig().shell
          : process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
      const shellArgs = process.platform === "win32" ? ["-NoLogo"] : ["-l"];
      const term = pty.spawn(shell, shellArgs, {
        name: "xterm-256color",
        cols: Math.max(20, cols || 80),
        rows: Math.max(10, rows || 24),
        cwd,
        env: { ...process.env, TERM: "xterm-256color" } as Record<string, string>,
      });
      this.ptys.set(termId, term);

      term.onData((data) => {
        if (this.activePort === port) {
          port.postMessage({
            kind: "term-event",
            termId,
            event: { type: "data", data },
          });
        }
      });

      term.onExit((ev) => {
        if (this.ptys.get(termId) === term) {
          this.ptys.delete(termId);
        }
        if (this.activePort === port) {
          port.postMessage({
            kind: "term-event",
            termId,
            event: { type: "exit", code: ev.exitCode ?? null },
          });
        }
      });
    } catch (err) {
      reportUtilityError(err, "terminal:spawn", { workspaceUri });
      const message = err instanceof Error ? err.message : "Failed to open local terminal";
      port.postMessage({
        kind: "term-event",
        termId,
        event: { type: "error", message },
      });
    }
  }

  private wrapCloudError(error: unknown, response: Response): OrchError {
    const httpErr = toOrchHttpError(response.status, error);
    return new OrchError(httpErr.status, httpErr.code, httpErr.message);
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

  private createApp() {
    return createOrchApp({
      repo: this.repo,
      host: this.host,
      events: this.events,
      uploads: this.uploads,
      allowedOrigins: [],
      isDraining: () => this.draining,
      onUnhandledError: (err, context) => {
        reportUtilityError(err, context ? `rpc:${context}` : "rpc:unhandled");
      },
      authenticate: async () => this.tokens?.user ?? null,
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
      onUserEventsSubscribe: (userId, workspaceUri) =>
        workspaceUri ? this.acquireWatcher(userId, workspaceUri) : () => undefined,
    });
  }

  async shutdown(): Promise<void> {
    this.draining = true;
    for (const pending of this.pendingRefreshes.values()) {
      clearTimeout(pending.timer);
      pending.resolve(this.tokens);
    }
    this.pendingRefreshes.clear();
    this.cleanupPortResources();
    for (const w of this.watchers.values()) {
      if (w.timer) clearTimeout(w.timer);
      await w.watcher.close().catch(() => undefined);
    }
    this.watchers.clear();
    await this.host?.disposeAll().catch(() => undefined);
    if (this.activePort) {
      try {
        this.activePort.close();
      } catch {
      }
      this.activePort = null;
    }
    this.db?.close();
  }
}

const service = new LocalUtilityService();

process.parentPort.on("message", (event) => {
  const data = event.data as
    | ({ type: "init" } & InitConfig)
    | { type: "connect-port" }
    | { type: "auth-tokens"; tokens: DesktopAuthTokens | null }
    | { type: "auth-tokens-reply"; requestId?: number; tokens: DesktopAuthTokens | null }
    | { type: "shutdown" };

  if (data.type === "init") {
    void service.init(data).catch((err) => {
      reportUtilityError(err, "init");
      process.exit(1);
    });
  } else if (data.type === "connect-port") {
    const port = event.ports[0];
    if (port) service.attachPort(port);
  } else if (data.type === "auth-tokens") {
    service.setTokens(data.tokens);
  } else if (data.type === "auth-tokens-reply") {
    service.handleRefreshReply(data.requestId, data.tokens);
  } else if (data.type === "shutdown") {
    void service.shutdown().finally(() => process.exit(0));
  }
});
