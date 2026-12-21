import {
  DEFAULT_CLOUD_API_URL,
  scrubSentryBreadcrumb,
  scrubSentryEvent,
  type DesktopAuthTokens,
  type InteractionDto,
} from "@orch/protocol";
import * as Sentry from "@sentry/electron/main";
import {
  BrowserWindow,
  Menu,
  MessageChannelMain,
  Notification,
  app,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  shell,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import electronUpdater from "electron-updater";
import { existsSync, realpathSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DesktopAuthVault } from "./auth.ts";
import { startOneShotLoopback, type LoopbackListener } from "./loopback.ts";

const { autoUpdater } = electronUpdater;
const __dirname = dirname(fileURLToPath(import.meta.url));
app.setName("Orch");
if (process.platform === "win32") {
  app.setAppUserModelId(app.isPackaged ? "dev.orch.desktop" : process.execPath);
}
const ORCH_APP_HOST = "app";
const ORCH_APP_ORIGIN = `orch://${ORCH_APP_HOST}`;
const RENDERER_DIST_DIR = resolve(__dirname, "../renderer");
const RELEASES_LATEST_URL = "https://github.com/sameer786ss/orch/releases/latest";
const WINDOWS_LATEST_YML_URL = `${RELEASES_LATEST_URL}/download/latest.yml`;
const UPDATER_FETCH_TIMEOUT_MS = 10_000;
const TRANSIENT_NET_ERROR_RE =
  /ERR_CONNECTION_TIMED_OUT|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED|ERR_CONNECTION_CLOSED|ERR_TIMED_OUT|ETIMEDOUT|ECONNRESET|ENOTFOUND|TimeoutError|AbortError/i;

function isTransientNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err ?? "");
  return TRANSIENT_NET_ERROR_RE.test(msg);
}

function isNewerSemver(remote: string, current: string): boolean {
  const parse = (raw: string) => {
    const clean = raw.trim().replace(/^v/i, "");
    const [core, pre = ""] = clean.split("-", 2);
    const nums = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { nums: [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0], pre };
  };
  const a = parse(remote);
  const b = parse(current);
  for (let i = 0; i < 3; i += 1) {
    if (a.nums[i]! !== b.nums[i]!) return a.nums[i]! > b.nums[i]!;
  }
  return a.pre === "" && b.pre !== "";
}

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch@${app.getVersion()}`,
  environment: app.isPackaged ? "production" : "development",
  tracesSampleRate: app.isPackaged ? 0.2 : 1.0,
  attachStacktrace: true,
  initialScope: {
    tags: {
      platform: process.platform,
      arch: process.arch,
      process: "main",
    },
  },
  beforeSend(event) {
    return scrubSentryEvent(event);
  },
  beforeBreadcrumb(breadcrumb) {
    return scrubSentryBreadcrumb(breadcrumb);
  },
});

protocol.registerSchemesAsPrivileged([
  {
    scheme: "orch",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

function syncMainSentryUser(tokens: DesktopAuthTokens | null): void {
  if (!tokens) {
    Sentry.setUser(null);
    return;
  }
  Sentry.setUser({
    id: tokens.user.id,
    email: tokens.user.email ?? undefined,
  });
}

let authSyncSeq = 0;
const pendingAuthAcks = new Map<number, () => void>();

function syncUtilityTokens(tokens: DesktopAuthTokens | null): Promise<void> {
  const proc = backendProc;
  if (!proc) return Promise.resolve();
  const requestId = ++authSyncSeq;
  return new Promise<void>((resolve) => {
    pendingAuthAcks.set(requestId, resolve);
    proc.postMessage({ type: "auth-tokens", tokens, requestId });
  });
}

function broadcastAuthState(tokens: DesktopAuthTokens | null): void {
  syncMainSentryUser(tokens);
  void syncUtilityTokens(tokens).then(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send("orch:auth-updated", tokens);
    }
  });
}

function captureDesktopError(
  err: unknown,
  area: string,
  action: string,
  extra?: Record<string, unknown>,
): void {
  const errorObj = err instanceof Error ? err : new Error(String(err));
  Sentry.withScope((scope) => {
    scope.setTag("orch.area", area);
    scope.setTag("orch.action", action);
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        scope.setExtra(k, v);
      }
    }
    Sentry.captureException(errorObj);
  });
}

let mainWindow: BrowserWindow | null = null;
let backendProc: UtilityProcess | null = null;
let authVault: DesktopAuthVault | null = null;
let utilityReadyPromise: Promise<UtilityProcess> | null = null;
let connectorLoopback: LoopbackListener | null = null;
let isQuitting = false;
let shutdownCompleted = false;
const activeNotifications = new Map<string, Notification>();

function isAllowedExternalUrl(raw: string, protocols: readonly string[]): boolean {
  try {
    const parsed = new URL(raw);
    return protocols.includes(parsed.protocol);
  } catch {
    return false;
  }
}

function focusMainThread(threadId: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send("orch:open-thread", threadId);
}

function resolveResourcePath(fileName: string): string | undefined {
  const candidate = app.isPackaged
    ? join(process.resourcesPath, fileName)
    : join(__dirname, "../../resources", fileName);
  return existsSync(candidate) ? candidate : undefined;
}

function getNotificationIcon(): Electron.NativeImage | undefined {
  if (process.platform === "darwin") return undefined;
  const iconPath = resolveResourcePath("icon.png");
  return iconPath ? nativeImage.createFromPath(iconPath) : undefined;
}

function showLocalInteractionNotification(payload: {
  threadId: string;
  threadTitle: string;
  workspaceLabel: string;
  interaction: InteractionDto;
}): void {
  if (!Notification.isSupported()) return;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return;

  const { interaction, threadId, workspaceLabel } = payload;
  activeNotifications.get(interaction.id)?.close();

  const icon = getNotificationIcon();

  const isApproval = interaction.kind === "approval";
  const title = isApproval
    ? `Orch · Approve command (${workspaceLabel})`
    : `Orch · Question (${workspaceLabel})`;
  const body = isApproval ? interaction.command : interaction.question;

  const useMacInlineReply =
    process.platform === "darwin" && !isApproval && interaction.allowFreeText;

  const actions: Electron.NotificationAction[] = isApproval
    ? [
        { type: "button", text: "Approve" },
        { type: "button", text: "Deny" },
      ]
    : useMacInlineReply
      ? []
      : interaction.options.slice(0, 2).map((opt) => ({
          type: "button",
          text: opt.slice(0, 28),
        }));

  const notification = new Notification({
    title,
    body: body.slice(0, 240),
    ...(icon ? { icon } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    ...(useMacInlineReply
      ? { hasReply: true, replyPlaceholder: "Reply to Orch..." }
      : {}),
  });

  notification.on("action", (_ev, index) => {
    activeNotifications.delete(interaction.id);
    if (isApproval) {
      backendProc?.postMessage({
        type: "interaction-action",
        interactionId: interaction.id,
        decision: index === 0 ? "allow_once" : "deny",
      });
    } else {
      const answer = interaction.options[index];
      if (answer) {
        backendProc?.postMessage({
          type: "interaction-action",
          interactionId: interaction.id,
          answer,
        });
      } else {
        focusMainThread(threadId);
      }
    }
  });

  notification.on("reply", (_ev, reply) => {
    activeNotifications.delete(interaction.id);
    if (!isApproval && reply.trim()) {
      backendProc?.postMessage({
        type: "interaction-action",
        interactionId: interaction.id,
        answer: reply.trim(),
      });
    }
  });

  notification.on("click", () => {
    activeNotifications.delete(interaction.id);
    focusMainThread(threadId);
  });

  notification.on("close", () => {
    activeNotifications.delete(interaction.id);
  });

  activeNotifications.set(interaction.id, notification);
  notification.show();
}

function showLocalRunNotification(payload: {
  threadId: string;
  threadTitle: string;
  workspaceLabel: string;
  status: string;
  errorMessage?: string | null;
}): void {
  if (!Notification.isSupported()) return;
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()) return;

  const icon = getNotificationIcon();
  const notification = new Notification({
    title:
      payload.status === "failed"
        ? `Orch · Run failed (${payload.workspaceLabel})`
        : `Orch · ${payload.threadTitle}`,
    body:
      payload.status === "failed"
        ? payload.errorMessage || "Agent run failed."
        : "Finished working on your request.",
    ...(icon ? { icon } : {}),
  });
  notification.on("click", () => {
    focusMainThread(payload.threadId);
  });
  notification.show();
}

function closeConnectorLoopback(): void {
  connectorLoopback?.close();
  connectorLoopback = null;
}

async function startConnectorLoopback(): Promise<string> {
  closeConnectorLoopback();
  const listener = await startOneShotLoopback({
    path: "/oauth/composio",
    htmlMessage: "Connector authorized. You can close this tab and return to Orch.",
    onCallback: (searchParams) => {
      if (connectorLoopback === listener) {
        connectorLoopback = null;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("orch:connector-callback", searchParams.toString());
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    },
  });
  connectorLoopback = listener;
  return listener.url;
}

function ensureUtilityProcess(): Promise<UtilityProcess> {
  if (utilityReadyPromise && backendProc) {
    return utilityReadyPromise;
  }
  if (!authVault) {
    return Promise.reject(new Error("Auth vault not initialized"));
  }

  const vault = authVault;
  const proc = utilityProcess.fork(join(__dirname, "utility.mjs"), [], {
    serviceName: "orch-host",
  });
  backendProc = proc;

  utilityReadyPromise = new Promise<UtilityProcess>((resolve, reject) => {
    let settled = false;

    proc.on("message", (msg: unknown) => {
      const data = msg as {
        type?: string;
        requestId?: number;
        context?: string;
        name?: string;
        message?: string;
        stack?: string;
        extra?: Record<string, unknown>;
      };
      if (data?.type === "utility-ready") {
        settled = true;
        Sentry.addBreadcrumb({
          category: "utility",
          message: "Local utility process ready",
          level: "info",
        });
        resolve(proc);
      } else if (data?.type === "auth-tokens-ack") {
        if (typeof data.requestId === "number") {
          const done = pendingAuthAcks.get(data.requestId);
          if (done) {
            pendingAuthAcks.delete(data.requestId);
            done();
          }
        }
      } else if (data?.type === "sentry-error") {
        const forwarded = new Error(data.message || "Utility process error");
        if (data.name) forwarded.name = data.name;
        if (data.stack) forwarded.stack = data.stack;
        Sentry.withScope((scope) => {
          scope.setTag("process", "utility");
          scope.setTag("orch.area", "utility");
          scope.setTag("orch.context", data.context || "unknown");
          if (data.extra) {
            for (const [k, v] of Object.entries(data.extra)) {
              scope.setExtra(k, v);
            }
          }
          Sentry.captureException(forwarded);
        });
      } else if (data?.type === "local-notify-interaction") {
        showLocalInteractionNotification(
          data as unknown as Parameters<typeof showLocalInteractionNotification>[0],
        );
      } else if (data?.type === "local-dismiss-interaction") {
        const id = (data as { interactionId?: string }).interactionId;
        if (id) {
          activeNotifications.get(id)?.close();
          activeNotifications.delete(id);
        }
      } else if (data?.type === "local-notify-run") {
        showLocalRunNotification(
          data as unknown as Parameters<typeof showLocalRunNotification>[0],
        );
      } else if (data?.type === "request-auth-refresh") {
        void vault.refresh(true).then((refreshed) => {
          const current = vault.getTokens();
          broadcastAuthState(refreshed ?? current);
          proc.postMessage({
            type: "auth-tokens-reply",
            requestId: data.requestId,
            tokens: refreshed ?? current,
          });
        });
      }
    });

    proc.on("exit", (code) => {
      for (const done of pendingAuthAcks.values()) done();
      pendingAuthAcks.clear();
      if (backendProc === proc) {
        backendProc = null;
        utilityReadyPromise = null;
        if (!isQuitting && mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
          mainWindow.webContents.send("orch:utility-reset");
        }
      }
      if (!settled) {
        settled = true;
        reject(new Error(`Utility process exited unexpectedly (${code})`));
      } else if (!isQuitting && code !== 0) {
        captureDesktopError(
          new Error(`Utility process exited unexpectedly (${code})`),
          "utility",
          "unexpected_exit",
          { exitCode: code },
        );
      }
    });
  });

  proc.postMessage({
    type: "init",
    dbPath: join(app.getPath("userData"), "orch.sqlite"),
    defaultWorkspaceDir: join(app.getPath("userData"), "workspace"),
    cloudApiUrl: DEFAULT_CLOUD_API_URL,
    tokens: vault.getTokens(),
  });

  return utilityReadyPromise;
}

function registerRendererProtocol(): void {
  const realRoot = existsSync(RENDERER_DIST_DIR) ? realpathSync(RENDERER_DIST_DIR) : RENDERER_DIST_DIR;
  const rootPrefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`;

  protocol.handle("orch", async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    if (parsed.hostname !== ORCH_APP_HOST) {
      return new Response("Not Found", { status: 404 });
    }

    let pathname: string;
    try {
      pathname = decodeURIComponent(parsed.pathname);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    const isSpaRoute = pathname === "/" || extname(pathname) === "";
    const relPath = (isSpaRoute ? "/index.html" : pathname).replace(/^\/+/, "");
    const targetPath = resolve(realRoot, relPath);
    if (targetPath !== realRoot && !targetPath.startsWith(rootPrefix)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (!existsSync(targetPath)) {
      return new Response("Not Found", { status: 404 });
    }
    const realTarget = realpathSync(targetPath);
    if (realTarget !== realRoot && !realTarget.startsWith(rootPrefix)) {
      return new Response("Forbidden", { status: 403 });
    }
    const res = await net.fetch(pathToFileURL(realTarget).href);
    const ext = extname(realTarget).toLowerCase();
    if (ext === ".woff2" || ext === ".ttf") {
      const headers = new Headers(res.headers);
      headers.set("content-type", ext === ".woff2" ? "font/woff2" : "font/ttf");
      return new Response(res.body, { status: res.status, headers });
    }
    return res;
  });
}

const TITLEBAR_BG = "#0a0909";
const TITLEBAR_HEIGHT = 40;
const TITLEBAR_SYMBOL_ACTIVE = "#a09b98";
const TITLEBAR_SYMBOL_INACTIVE = "#706b68";

function createWindow(): void {
  const isMac = process.platform === "darwin";
  const windowIconPath = isMac
    ? undefined
    : resolveResourcePath(process.platform === "win32" ? "icon.ico" : "icon.png") ??
      resolveResourcePath("icon.png");

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 880,
    minHeight: 480,
    show: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: TITLEBAR_BG,
    title: "Orch",
    ...(windowIconPath ? { icon: windowIconPath } : {}),
    autoHideMenuBar: !isMac,
    titleBarStyle: isMac ? "hiddenInset" : "hidden",
    ...(isMac
      ? { trafficLightPosition: { x: 14, y: 14 } }
      : {
          titleBarOverlay: {
            color: TITLEBAR_BG,
            symbolColor: TITLEBAR_SYMBOL_ACTIVE,
            height: TITLEBAR_HEIGHT,
          },
        }),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
      v8CacheOptions: "bypassHeatCheck",
    },
  });

  if (!isMac) {
    mainWindow.setMenuBarVisibility(false);
  }

  const syncWindowState = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    mainWindow.webContents.send("orch:window-state", {
      maximized: mainWindow.isMaximized(),
      fullscreen: mainWindow.isFullScreen(),
      focused: mainWindow.isFocused(),
    });
  };

  const syncOverlayColor = (focused: boolean) => {
    if (isMac || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setTitleBarOverlay({
      color: TITLEBAR_BG,
      symbolColor: focused ? TITLEBAR_SYMBOL_ACTIVE : TITLEBAR_SYMBOL_INACTIVE,
      height: TITLEBAR_HEIGHT,
    });
  };

  mainWindow.on("focus", () => {
    syncOverlayColor(true);
    syncWindowState();
  });
  mainWindow.on("blur", () => {
    syncOverlayColor(false);
    syncWindowState();
  });
  mainWindow.on("maximize", syncWindowState);
  mainWindow.on("unmaximize", syncWindowState);
  mainWindow.on("enter-full-screen", syncWindowState);
  mainWindow.on("leave-full-screen", syncWindowState);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
  });

  mainWindow.webContents.on("did-finish-load", () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
    void mainWindow.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
    syncWindowState();
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") {
      captureDesktopError(
        new Error(`Renderer process gone: ${details.reason}`),
        "renderer",
        "render_process_gone",
        { reason: details.reason, exitCode: details.exitCode },
      );
    }
  });

  mainWindow.on("unresponsive", () => {
    Sentry.captureMessage("Renderer window became unresponsive", {
      level: "warning",
      tags: { "orch.area": "renderer", "orch.action": "unresponsive" },
    });
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url, ["http:", "https:"])) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadURL(`${ORCH_APP_ORIGIN}/`);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    nativeTheme.themeSource = "dark";
    if (process.platform !== "darwin") {
      Menu.setApplicationMenu(null);
    }
    registerRendererProtocol();
    authVault = new DesktopAuthVault({
      onTokensChanged: (tokens) => {
        broadcastAuthState(tokens);
        if (tokens && mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
      },
      onSignInError: (message) => {
        mainWindow?.webContents.send("orch:auth-error", message);
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
      },
    });
    void authVault.ready().then(() => {
      const tokens = authVault?.getTokens() ?? null;
      syncMainSentryUser(tokens);
      void ensureUtilityProcess().catch((err) => {
        captureDesktopError(err, "utility", "boot");
      });
    });

    ipcMain.on("orch:request-utility-port", (event) => {
      void ensureUtilityProcess()
        .then((proc) => {
          if (event.sender.isDestroyed()) return;
          const { port1, port2 } = new MessageChannelMain();
          proc.postMessage({ type: "connect-port" }, [port1]);
          event.sender.postMessage("orch:utility-port", null, [port2]);
        })
        .catch((err) => {
          captureDesktopError(err, "utility", "connect_port");
        });
    });

    ipcMain.handle("auth:get", async () => {
      await authVault?.ready();
      return authVault?.getTokens() ?? null;
    });
    ipcMain.handle("auth:open-signin", async () => {
      await authVault?.openSignIn();
      return true;
    });
    ipcMain.handle("auth:refresh", async () => {
      if (!authVault) return null;
      const refreshed = await authVault.refresh(true);
      return refreshed ?? authVault.getTokens();
    });
    ipcMain.handle("auth:clear", async () => {
      await authVault?.clear();
      broadcastAuthState(null);
      return true;
    });

    ipcMain.handle("dialog:pick-directory", async () => {
      if (!mainWindow || mainWindow.isDestroyed()) return null;
      const res = await dialog.showOpenDialog(mainWindow, {
        properties: ["openDirectory", "createDirectory"],
      });
      return res.canceled ? null : (res.filePaths[0] ?? null);
    });

    ipcMain.handle("shell:open-external", async (_event, url: string) => {
      if (typeof url === "string" && isAllowedExternalUrl(url, ["http:", "https:", "mailto:"])) {
        await shell.openExternal(url);
      }
    });

    ipcMain.handle("connector:start-loopback", () => startConnectorLoopback());

    ipcMain.handle("updater:check", async () => {
      if (!app.isPackaged) {
        return { status: "idle" };
      }
      try {
        if (process.platform === "darwin") {
          const res = await net.fetch(WINDOWS_LATEST_YML_URL, {
            headers: { "cache-control": "no-cache" },
            signal: AbortSignal.timeout(UPDATER_FETCH_TIMEOUT_MS),
          });
          if (res.status === 404) {
            return { status: "up-to-date" };
          }
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const yml = await res.text();
          const match = /^version:\s*['"]?([^\s'"]+)/m.exec(yml);
          const remoteVersion = match?.[1]?.trim();
          if (remoteVersion && isNewerSemver(remoteVersion, app.getVersion())) {
            return { status: "manualUpdate", version: remoteVersion };
          }
          return { status: "up-to-date" };
        }
        if (process.platform === "win32") {
          const res = await autoUpdater.checkForUpdates();
          return {
            status: res?.isUpdateAvailable ? "downloading" : "up-to-date",
            version: res?.updateInfo?.version,
          };
        }
        return { status: "up-to-date" };
      } catch (err) {
        if (isTransientNetworkError(err)) {
          return { status: "idle" };
        }
        captureDesktopError(err, "updater", "check");
        return {
          status: "error",
          error: err instanceof Error ? err.message : "Update check failed",
        };
      }
    });

    ipcMain.handle("updater:install", async () => {
      if (process.platform === "darwin") {
        await shell.openExternal(RELEASES_LATEST_URL);
        app.quit();
        return true;
      }
      if (process.platform === "win32") {
        mainWindow?.webContents.send("orch:updater-status", { status: "installing" });
        autoUpdater.quitAndInstall();
        return true;
      }
      return false;
    });

    if (process.platform === "win32") {
      autoUpdater.on("update-available", (info) => {
        mainWindow?.webContents.send("orch:updater-status", {
          status: "downloading",
          version: info.version,
          percent: 0,
        });
      });
      autoUpdater.on("download-progress", (progress) => {
        mainWindow?.webContents.send("orch:updater-status", {
          status: "downloading",
          percent: Math.round(progress.percent),
        });
      });
      autoUpdater.on("update-downloaded", (info) => {
        mainWindow?.webContents.send("orch:updater-status", {
          status: "downloaded",
          version: info.version,
          percent: 100,
        });
      });
      autoUpdater.on("error", (err) => {
        if (isTransientNetworkError(err)) {
          mainWindow?.webContents.send("orch:updater-status", { status: "idle" });
          return;
        }
        captureDesktopError(err, "updater", "auto_updater");
        mainWindow?.webContents.send("orch:updater-status", {
          status: "error",
          error: err.message,
        });
      });
    }

    createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", (event) => {
    isQuitting = true;
    authVault?.dispose();
    closeConnectorLoopback();
    if (!shutdownCompleted && backendProc) {
      event.preventDefault();
      const proc = backendProc;
      const finish = () => {
        if (shutdownCompleted) return;
        shutdownCompleted = true;
        app.quit();
      };
      const timer = setTimeout(finish, 2000);
      timer.unref();
      proc.once("exit", () => {
        clearTimeout(timer);
        finish();
      });
      try {
        proc.postMessage({ type: "shutdown" });
      } catch {
        clearTimeout(timer);
        finish();
      }
    }
  });
}
