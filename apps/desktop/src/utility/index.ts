import { createOrchClient, toOrchHttpError } from "@orch/api-client";
import { LocalExecDriver, LocalExecRegistry, initLocalGitRepo } from "@orch/exec/local";
import { OrchHarness, UserEventHub } from "@orch/harness";
import { createOrchHttpApp, createOrchPino } from "@orch/http";
import {
  DEFAULT_CLOUD_API_URL,
  DEFAULT_WORKSPACE_LABEL,
  ERROR_CODES,
  LOCAL_DEFAULT_WORKSPACE,
  ORCH_VERSION,
  OrchError,
  SKIP_DIRS,
  TERMINAL_MAX_COLS,
  TERMINAL_MAX_ROWS,
  TERMINAL_MIN_COLS,
  TERMINAL_MIN_ROWS,
  isBilledModel,
  type ApprovalDecision,
  type DesktopAuthTokens,
} from "@orch/protocol";
import {
  composioConnectRoute,
  composioDisconnectRoute,
  composioToolkitsRoute,
  transcribeTokenRoute,
} from "@orch/protocol/routes";
import { SqliteOrchStorage } from "@orch/storage/sqlite";
import * as Sentry from "@sentry/electron/utility";
import { net } from "electron/utility";
import fixPath from "fix-path";
import * as pty from "node-pty";
import { existsSync, mkdirSync, watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElectronFetch } from "../shared/electronFetch.ts";

fixPath();

const electronFetch = createElectronFetch(net.fetch);

const utilityPino = createOrchPino("orch-desktop");
const isProd = process.env.NODE_ENV === "production";
const desktopVersion = process.env.ORCH_APP_VERSION?.trim() || ORCH_VERSION;

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch-desktop@${desktopVersion}`,
  environment: isProd ? "production" : "development",
  tracesSampleRate: isProd ? 0.2 : 1.0,
  attachStacktrace: true,
  includeLocalVariables: false,
  integrations: [
    Sentry.pinoIntegration({ log: { levels: ["error", "fatal"] } }),
  ],
});

function syncUtilitySentryUser(tokens: DesktopAuthTokens | null): void {
  if (!tokens) {
    Sentry.setUser(null);
    return;
  }
  Sentry.setUser({
    id: tokens.user.id,
    email: tokens.user.email ?? undefined,
    username: tokens.user.displayName ?? undefined,
  });
}

function reportUtilityError(
  err: unknown,
  context: string,
  extra?: Record<string, unknown>,
): void {
  utilityPino.error({ err, context, extra }, "utility error");
  const normalized =
    err instanceof Error ? err : new Error(String(err), { cause: err });
  Sentry.withScope((scope) => {
    scope.setTag("orch.area", "utility");
    scope.setTag("orch.context", context);
    if (extra) scope.setExtras(extra);
    if (!(err instanceof Error) && err !== undefined) {
      scope.setExtra("rawError", err);
    }
    Sentry.captureException(normalized);
  });
}

interface InitConfig {
  dbPath: string;
  defaultWorkspaceDir: string;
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
  private storage!: SqliteOrchStorage;
  private events!: UserEventHub;
  private harness!: OrchHarness;
  private cloudClient!: ReturnType<typeof createOrchClient>;
  private app: ReturnType<typeof createOrchHttpApp> | null = null;
  private activePort: UtilityPort | null = null;
  private defaultWorkspaceDir!: string;
  private cloudApiUrl = DEFAULT_CLOUD_API_URL;
  private tokens: DesktopAuthTokens | null = null;
  private draining = false;
  private initialized = false;
  private refreshSeq = 0;

  private readonly execRegistry = new LocalExecRegistry();
  private readonly drivers = new Map<string, LocalExecDriver>();
  private inflightAuthRefresh: Promise<DesktopAuthTokens | null> | null = null;
  private readonly pendingRefreshes = new Map<
    number,
    { resolve: (tokens: DesktopAuthTokens | null) => void; timer: NodeJS.Timeout }
  >();
  private readonly activeRequests = new Map<
    string,
    { controller: AbortController; reader?: ReadableStreamDefaultReader<Uint8Array> }
  >();
  private readonly ptys = new Map<string, pty.IPty>();
  private readonly ptyFlushTimers = new Map<string, { buf: string; timer: NodeJS.Timeout }>();
  private readonly watchers = new Map<
    string,
    {
      refCount: number;
      userRefs: Map<string, number>;
      watcher: FSWatcher;
      pending: Set<string>;
      timer: NodeJS.Timeout | null;
    }
  >();

  async init(cfg: InitConfig): Promise<void> {
    this.defaultWorkspaceDir = cfg.defaultWorkspaceDir;
    this.cloudApiUrl = cfg.cloudApiUrl.replace(/\/+$/, "");
    this.tokens = cfg.tokens;
    syncUtilitySentryUser(cfg.tokens);

    if (this.initialized) return;
    this.initialized = true;

    mkdirSync(path.dirname(cfg.dbPath), { recursive: true });
    mkdirSync(this.defaultWorkspaceDir, { recursive: true });

    this.storage = new SqliteOrchStorage(cfg.dbPath);
    await this.storage.init();

    this.cloudClient = createOrchClient({
      baseUrl: this.cloudApiUrl,
      getToken: () => this.requireFreshToken(),
      fetch: electronFetch,
    });

    this.events = new UserEventHub();

    const resolveDriver = (userId: string, workspaceUri: string): LocalExecDriver => {
      const key = `${userId}::${workspaceUri}`;
      let driver = this.drivers.get(key);
      if (!driver) {
        const rootDir = this.resolveCwd(workspaceUri);
        driver = new LocalExecDriver({
          rootDir,
          workspaceUri,
          registry: this.execRegistry,
          onFileWritten: (relPath) => {
            this.events.publishUser(userId, {
              type: "workspace_files_changed",
              workspaceUri,
              paths: [relPath],
            });
          },
        });
        this.drivers.set(key, driver);
      }
      return driver;
    };

    const resolveGatewayEndpoint = async () => ({
      baseUrl: `${this.cloudApiUrl}/v1/gateway`,
      apiKey: await this.requireFreshToken(),
    });

    this.harness = new OrchHarness({
      storage: this.storage,
      events: this.events,
      defaultWorkspaceUri: LOCAL_DEFAULT_WORKSPACE,
      resolveExecutionDriver: async ({ userId, workspaceUri }) =>
        resolveDriver(userId, workspaceUri),
      resolveMainLlmEndpoint: resolveGatewayEndpoint,
      resolveUtilityLlmEndpoint: resolveGatewayEndpoint,
      gateway: {
        webSearch: (args, signal) =>
          this.cloudCall(
            () => this.cloudClient.POST("/v1/gateway/web-search", { body: args, signal }),
          ),
        getComposioMetaTools: (_userId, signal) =>
          this.cloudCall(
            () => this.cloudClient.POST("/v1/gateway/composio/meta-tools", { signal }),
          ),
        executeComposioMetaTool: async (_userId, input, signal) => {
          const data = await this.cloudCall(() =>
            this.cloudClient.POST("/v1/gateway/composio/meta-execute", { body: input, signal }),
          );
          return {
            successful: data.successful,
            data: data.data ?? null,
            error: data.error ?? null,
          };
        },
        listConnectedToolkits: async () => {
          const data = await this.cloudCall(() =>
            this.cloudClient.GET("/v1/gateway/composio/toolkits"),
          );
          return data.toolkits.filter((t) => t.connected).map((t) => t.name);
        },
      },
      checkBudgetBeforeRun: async () => {
        const data = await this.cloudCall(() => this.cloudClient.GET("/v1/budget"));
        if (data.exceeded) {
          throw OrchError.rateLimited(
            `Monthly free compute credit of $${data.limitUsd.toFixed(2)} reached. Resets on the 1st of next month.`,
            ERROR_CODES.BUDGET_EXCEEDED,
          );
        }
      },
      onTurnUsage: async (userId, _threadId, _usage, modelId) => {
        if (!isBilledModel(modelId)) return;
        const { data } = await this.cloudClient.GET("/v1/budget");
        if (data) {
          this.events.publishUser(userId, { type: "budget_updated", budget: data });
        }
      },
      onInteractionCreated: async (_userId, thread, interaction) => {
        process.parentPort.postMessage({
          type: "local-notify-interaction",
          threadId: thread.id,
          threadTitle: thread.title,
          workspaceLabel: thread.workspaceLabel,
          interaction,
        });
      },
      onInteractionResolved: async (_userId, interaction) => {
        process.parentPort.postMessage({
          type: "local-dismiss-interaction",
          interactionId: interaction.id,
        });
      },
      onRunFinished: async (_userId, thread, run) => {
        if (run.status === "completed" || run.status === "failed") {
          process.parentPort.postMessage({
            type: "local-notify-run",
            threadId: thread.id,
            threadTitle: thread.title,
            workspaceLabel: thread.workspaceLabel,
            status: run.status,
            errorMessage: run.errorMessage ?? null,
          });
        }
      },
      onError: (err, context) => {
        reportUtilityError(err, `harness:${context}`);
      },
    });
    await this.harness.reconcileStaleState();

    this.app = createOrchHttpApp({
      harness: this.harness,
      pino: utilityPino,
      allowedOrigins: [],
      isDraining: () => this.draining,
      onUnhandledError: (err, context) => {
        reportUtilityError(err, context ? `rpc:${context}` : "rpc:unhandled");
      },
      authenticate: async () => this.tokens?.user ?? null,
      getBudget: () => this.cloudCall(() => this.cloudClient.GET("/v1/budget")),
      workspace: {
        registerWorkspace: async (_userId, body) => {
          const workspaceUri = body.workspaceUri?.trim() || LOCAL_DEFAULT_WORKSPACE;
          const resolved = this.resolveCwd(workspaceUri);
          mkdirSync(resolved, { recursive: true });
          if (body.initGit && !existsSync(path.join(resolved, ".git"))) {
            await initLocalGitRepo(resolved);
          }
          const label =
            workspaceUri === LOCAL_DEFAULT_WORKSPACE
              ? DEFAULT_WORKSPACE_LABEL
              : body.label.trim() || path.basename(resolved) || DEFAULT_WORKSPACE_LABEL;
          return {
            workspaceUri,
            label,
            repoUrl: null,
            lastUsedAt: new Date().toISOString(),
          };
        },
        deleteWorkspace: async (userId, workspaceUri) => {
          this.drivers.delete(`${userId}::${workspaceUri}`);
          const trimmed = workspaceUri.trim();
          const entry = this.watchers.get(trimmed);
          if (entry) {
            this.watchers.delete(trimmed);
            if (entry.timer) clearTimeout(entry.timer);
            try {
              entry.watcher.close();
            } catch {
            }
          }
        },
        resolveDriver: async (userId, workspaceUri) => resolveDriver(userId, workspaceUri),
      },
      mountAuthedRoutes: (hono) => {
        hono.openapi(transcribeTokenRoute, async (c) =>
          c.json(await this.cloudCall(() => this.cloudClient.POST("/v1/gateway/transcribe/token")), 200),
        );
        hono.openapi(composioToolkitsRoute, async (c) =>
          c.json(await this.cloudCall(() => this.cloudClient.GET("/v1/gateway/composio/toolkits")), 200),
        );
        hono.openapi(composioConnectRoute, async (c) => {
          const body = c.req.valid("json");
          return c.json(
            await this.cloudCall(() => this.cloudClient.POST("/v1/gateway/composio/connect", { body })),
            200,
          );
        });
        hono.openapi(composioDisconnectRoute, async (c) => {
          const { id } = c.req.valid("param");
          return c.json(
            await this.cloudCall(() =>
              this.cloudClient.DELETE("/v1/gateway/composio/connections/{id}", {
                params: { path: { id } },
              }),
            ),
            200,
          );
        });
      },
      onUserEventsSubscribe: (userId, workspaceUri) =>
        workspaceUri ? this.acquireWatcher(userId, workspaceUri) : () => undefined,
    });

    process.parentPort.postMessage({ type: "utility-ready" });
  }

  async handleInteractionAction(msg: {
    interactionId: string;
    decision?: ApprovalDecision;
    answer?: string;
  }): Promise<void> {
    const userId = this.tokens?.user?.id;
    if (!userId) return;
    await this.harness
      .respondInteraction(userId, msg.interactionId, {
        decision: msg.decision,
        answer: msg.answer,
      })
      .catch((err) => reportUtilityError(err, "notification:interaction_action"));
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
    syncUtilitySentryUser(tokens);
  }

  handleRefreshReply(requestId: number | undefined, tokens: DesktopAuthTokens | null): void {
    this.tokens = tokens;
    syncUtilitySentryUser(tokens);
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

    for (const pending of this.ptyFlushTimers.values()) {
      clearTimeout(pending.timer);
    }
    this.ptyFlushTimers.clear();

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
        const cols = Number.isFinite(msg.cols)
          ? Math.min(TERMINAL_MAX_COLS, Math.max(TERMINAL_MIN_COLS, Math.trunc(msg.cols)))
          : 80;
        const rows = Number.isFinite(msg.rows)
          ? Math.min(TERMINAL_MAX_ROWS, Math.max(TERMINAL_MIN_ROWS, Math.trunc(msg.rows)))
          : 24;
        term.resize(cols, rows);
      }
    } else if (msg.kind === "term-close") {
      const pending = this.ptyFlushTimers.get(msg.termId);
      if (pending) {
        clearTimeout(pending.timer);
        this.ptyFlushTimers.delete(msg.termId);
      }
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
        res.body !== null && msg.method !== "HEAD" && res.status !== 204 && res.status !== 304;

      port.postMessage({
        kind: "http-response",
        id: msg.id,
        status: res.status,
        statusText: res.statusText,
        headers: Array.from(res.headers.entries()),
        hasBody,
      });

      if (!hasBody || !res.body) return;

      const reader = res.body.getReader();
      state.reader = reader;

      while (true) {
        const { done, value } = await reader.read();
        if (done || controller.signal.aborted) break;
        if (value && value.byteLength > 0) {
          port.postMessage({ kind: "http-chunk", id: msg.id, chunk: value });
        }
      }

      if (!controller.signal.aborted) {
        port.postMessage({ kind: "http-end", id: msg.id });
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        utilityPino.error({ err, method: msg.method, url: msg.url }, "Local request failed");
        const base = err instanceof Error ? err.message : "Local request failed";
        const cause = err instanceof Error ? (err as { cause?: unknown }).cause : undefined;
        const causeDetail =
          cause instanceof Error
            ? cause.message
            : typeof cause === "object" && cause !== null && "code" in cause
              ? String((cause as { code: unknown }).code)
              : "";
        const message = causeDetail ? `${base} (${causeDetail})` : base;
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
          ? "powershell.exe"
          : process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
      const shellArgs = process.platform === "win32" ? ["-NoLogo"] : ["-l"];
      const safeCols = Number.isFinite(cols)
        ? Math.min(TERMINAL_MAX_COLS, Math.max(TERMINAL_MIN_COLS, Math.trunc(cols)))
        : 80;
      const safeRows = Number.isFinite(rows)
        ? Math.min(TERMINAL_MAX_ROWS, Math.max(TERMINAL_MIN_ROWS, Math.trunc(rows)))
        : 24;
      const term = pty.spawn(shell, shellArgs, {
        name: "xterm-256color",
        cols: safeCols,
        rows: safeRows,
        cwd,
        env: { ...process.env, TERM: "xterm-256color" } as Record<string, string>,
      });
      this.ptys.set(termId, term);

      const flushTerm = () => {
        const entry = this.ptyFlushTimers.get(termId);
        if (!entry) return;
        this.ptyFlushTimers.delete(termId);
        if (entry.buf && this.activePort === port) {
          port.postMessage({
            kind: "term-event",
            termId,
            event: { type: "data", data: entry.buf },
          });
        }
      };

      term.onData((data) => {
        if (this.activePort !== port) return;
        const existingBuf = this.ptyFlushTimers.get(termId);
        if (existingBuf) {
          existingBuf.buf += data;
          if (existingBuf.buf.length >= 16_384) {
            clearTimeout(existingBuf.timer);
            flushTerm();
          }
          return;
        }
        const timer = setTimeout(flushTerm, 16);
        timer.unref();
        this.ptyFlushTimers.set(termId, { buf: data, timer });
      });

      term.onExit((ev) => {
        const pendingTerm = this.ptyFlushTimers.get(termId);
        if (pendingTerm) {
          clearTimeout(pendingTerm.timer);
          flushTerm();
        }
        if (this.ptys.get(termId) === term) this.ptys.delete(termId);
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

  private async cloudCall<T>(
    fn: () => Promise<{ data?: T; error?: unknown; response: Response }>,
  ): Promise<T> {
    const { data, error, response } = await fn();
    if (error || data === undefined) {
      throw this.wrapCloudError(error, response);
    }
    return data;
  }

  private async requireFreshToken(): Promise<string> {
    if (!this.tokens) {
      throw OrchError.unauthenticated("Please sign in to use cloud models");
    }
    if (this.tokens.expiresAt - Date.now() >= 45_000) {
      return this.tokens.idToken;
    }

    if (!this.inflightAuthRefresh) {
      const requestId = ++this.refreshSeq;
      this.inflightAuthRefresh = new Promise<DesktopAuthTokens | null>((resolve) => {
        const timer = setTimeout(() => {
          this.pendingRefreshes.delete(requestId);
          resolve(this.tokens);
        }, 15_000);
        timer.unref();
        this.pendingRefreshes.set(requestId, { resolve, timer });
        process.parentPort.postMessage({ type: "request-auth-refresh", requestId });
      }).finally(() => {
        this.inflightAuthRefresh = null;
      });
    }

    const refreshed = await this.inflightAuthRefresh;
    if (!refreshed?.idToken || refreshed.expiresAt <= Date.now()) {
      throw OrchError.unauthenticated("Session expired; please sign in again");
    }
    return refreshed.idToken;
  }

  private resolveCwd(workspaceUri: string): string {
    const trimmed = workspaceUri.trim();
    if (!trimmed || trimmed === LOCAL_DEFAULT_WORKSPACE || trimmed === "default") {
      return this.defaultWorkspaceDir;
    }
    if (trimmed.startsWith("file://")) {
      try {
        return fileURLToPath(trimmed);
      } catch {
        throw OrchError.badRequest("Invalid file:// workspace URI");
      }
    }
    if (trimmed.startsWith("local://")) {
      return path.resolve(trimmed.slice("local://".length));
    }
    return path.resolve(trimmed);
  }

  private acquireWatcher(userId: string, workspaceUri: string): () => void {
    const trimmed = workspaceUri.trim();
    if (!trimmed) return () => undefined;
    let cwd: string;
    try {
      cwd = this.resolveCwd(trimmed);
    } catch {
      return () => undefined;
    }
    if (!existsSync(cwd)) return () => undefined;

    const existing = this.watchers.get(trimmed);
    if (existing) {
      existing.refCount += 1;
      existing.userRefs.set(userId, (existing.userRefs.get(userId) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.releaseWatcher(trimmed, userId);
      };
    }

    const extraIgnored = new Set([
      ...SKIP_DIRS,
      ".pnpm-store",
      "out",
      ".nuxt",
      ".cache",
      ".parcel-cache",
      ".vite",
      "coverage",
      "vendor",
      "Pods",
      "DerivedData",
      ".idea",
    ]);

    const pending = new Set<string>();
    const userRefs = new Map<string, number>([[userId, 1]]);
    const state: {
      refCount: number;
      userRefs: Map<string, number>;
      watcher: FSWatcher;
      pending: Set<string>;
      timer: NodeJS.Timeout | null;
    } = {
      refCount: 1,
      userRefs,
      watcher: null as unknown as FSWatcher,
      pending,
      timer: null,
    };

    const scheduleEmit = (filename: string | Buffer | null) => {
      if (!filename) return;
      const rel = String(filename).replace(/\\/g, "/").replace(/^\.\//, "");
      if (!rel) return;
      const segments = rel.split("/");
      if (segments.length > 6 || segments.some((seg) => extraIgnored.has(seg))) return;
      if (pending.size < 64) pending.add(rel);
      if (state.timer) clearTimeout(state.timer);
      state.timer = setTimeout(() => {
        const paths = Array.from(pending.values());
        pending.clear();
        if (paths.length === 0) return;
        for (const uid of state.userRefs.keys()) {
          this.events.publishUser(uid, {
            type: "workspace_files_changed",
            workspaceUri: trimmed,
            paths,
          });
        }
      }, 650);
      state.timer.unref();
    };

    try {
      const watcher = watch(cwd, { recursive: true, persistent: false }, (_eventType, filename) => {
        scheduleEmit(filename);
      });
      watcher.on("error", (err) => {
        reportUtilityError(err, "watcher", { workspaceUri: trimmed });
      });
      state.watcher = watcher;
    } catch (err) {
      reportUtilityError(err, "watcher_init", { workspaceUri: trimmed });
      return () => undefined;
    }

    this.watchers.set(trimmed, state);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.releaseWatcher(trimmed, userId);
    };
  }

  private releaseWatcher(workspaceUri: string, userId: string): void {
    const entry = this.watchers.get(workspaceUri);
    if (!entry) return;
    const prevUserCount = entry.userRefs.get(userId) ?? 1;
    if (prevUserCount <= 1) entry.userRefs.delete(userId);
    else entry.userRefs.set(userId, prevUserCount - 1);
    entry.refCount -= 1;
    if (entry.refCount > 0) return;
    this.watchers.delete(workspaceUri);
    if (entry.timer) clearTimeout(entry.timer);
    try {
      entry.watcher.close();
    } catch {
    }
  }

  async shutdown(): Promise<void> {
    this.draining = true;
    for (const pending of this.pendingRefreshes.values()) {
      clearTimeout(pending.timer);
      pending.resolve(this.tokens);
    }
    this.pendingRefreshes.clear();
    this.cleanupPortResources();
    this.execRegistry.killAll();
    for (const w of this.watchers.values()) {
      if (w.timer) clearTimeout(w.timer);
      try {
        w.watcher.close();
      } catch {
      }
    }
    this.watchers.clear();
    await this.harness?.disposeAll().catch(() => undefined);
    await this.storage?.close().catch(() => undefined);
    await Sentry.flush(1500).catch(() => undefined);
    if (this.activePort) {
      try {
        this.activePort.close();
      } catch {
      }
      this.activePort = null;
    }
  }
}

const service = new LocalUtilityService();

process.parentPort.on("message", (event) => {
  const data = event.data as
    | ({ type: "init" } & InitConfig)
    | { type: "connect-port" }
    | { type: "auth-tokens"; tokens: DesktopAuthTokens | null; requestId?: number }
    | { type: "auth-tokens-reply"; requestId?: number; tokens: DesktopAuthTokens | null }
    | {
        type: "interaction-action";
        interactionId: string;
        decision?: ApprovalDecision;
        answer?: string;
      }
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
    if (typeof data.requestId === "number") {
      process.parentPort.postMessage({ type: "auth-tokens-ack", requestId: data.requestId });
    }
  } else if (data.type === "auth-tokens-reply") {
    service.handleRefreshReply(data.requestId, data.tokens);
  } else if (data.type === "interaction-action") {
    void service.handleInteractionAction(data);
  } else if (data.type === "shutdown") {
    void service.shutdown().finally(() => process.exit(0));
  }
});
