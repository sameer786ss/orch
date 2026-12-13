import { resolveLocalDirectory } from "@orch/core";
import {
  DEFAULT_CLOUD_API_URL,
  scrubSecretText,
  type DesktopAuthTokens,
} from "@orch/protocol";
import * as Sentry from "@sentry/electron/main";
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  ipcMain,
  nativeTheme,
  net,
  protocol,
  shell,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import electronUpdater from "electron-updater";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DesktopAuthVault } from "./auth.ts";

const { autoUpdater } = electronUpdater;
const __dirname = dirname(fileURLToPath(import.meta.url));
const ORCH_APP_HOST = "app";
const ORCH_APP_ORIGIN = `orch://${ORCH_APP_HOST}`;
const RENDERER_DIST_DIR = resolve(__dirname, "../renderer");
const RELEASES_LATEST_URL = "https://github.com/sameer786ss/orch/releases/latest";
const WINDOWS_LATEST_YML_URL = `${RELEASES_LATEST_URL}/download/latest.yml`;


app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-accelerated-2d-canvas");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
if (process.platform === "darwin") {
  app.commandLine.appendSwitch("use-angle", "metal");
  app.commandLine.appendSwitch("enable-zero-copy");
  app.commandLine.appendSwitch("enable-native-gpu-memory-buffers");
} else if (process.platform === "win32") {
  app.setAppUserModelId("dev.orch.desktop");
  app.commandLine.appendSwitch("use-angle", "d3d11");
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

function scrubValue(value: unknown): unknown {
  if (typeof value === "string") return scrubSecretText(value);
  if (Array.isArray(value)) return value.map(scrubValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/(authorization|token|secret|cookie|password|verifier|api[-_]?key)/i.test(k)) {
        out[k] = "[Filtered]";
      } else {
        out[k] = scrubValue(v);
      }
    }
    return out;
  }
  return value;
}

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim() || undefined,
  release: `orch-desktop@${app.getVersion()}`,
  environment: app.isPackaged ? "production" : "development",
  tracesSampleRate: app.isPackaged ? 0.2 : 1.0,
  attachStacktrace: true,
  sendDefaultPii: false,
  initialScope: {
    tags: {
      platform: process.platform,
      arch: process.arch,
      process: "main",
    },
  },
  beforeSend(event) {
    if (event.request?.headers) {
      delete event.request.headers.authorization;
      delete event.request.headers.Authorization;
      delete event.request.headers.cookie;
      delete event.request.headers.Cookie;
      delete event.request.headers["x-api-key"];
    }
    if (event.message) {
      event.message = scrubSecretText(event.message);
    }
    if (event.exception?.values) {
      for (const ex of event.exception.values) {
        if (ex.value) ex.value = scrubSecretText(ex.value);
      }
    }
    if (event.extra) {
      event.extra = scrubValue(event.extra) as Record<string, unknown>;
    }
    return event;
  },
  beforeBreadcrumb(breadcrumb) {
    if (breadcrumb.message) {
      breadcrumb.message = scrubSecretText(breadcrumb.message);
    }
    if (breadcrumb.data) {
      breadcrumb.data = scrubValue(breadcrumb.data) as Record<string, unknown>;
    }
    return breadcrumb;
  },
});

// Must run after Sentry.init(): @sentry/electron calls
// protocol.registerSchemesAsPrivileged for its own IPC scheme and proxies
// subsequent calls to merge schemes; calling it before Sentry.init() causes
// Sentry to overwrite `orch` and drop its secure/standard privileges.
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
let pendingDeepLink: string | null = null;
let localServerReadyPromise: Promise<{ baseUrl: string; token: string }> | null = null;
let isQuitting = false;

function handleDeepLink(url: string): void {
  if (!url.startsWith("orch://")) return;

  if (url.startsWith("orch://auth-callback") && authVault) {
    Sentry.addBreadcrumb({
      category: "auth",
      message: "Received desktop auth-callback deep link",
      level: "info",
    });
    void authVault
      .completeCallback(url)
      .then((tokens) => {
        syncMainSentryUser(tokens);
        backendProc?.postMessage({ type: "auth-tokens", tokens });
        mainWindow?.webContents.send("orch:auth-updated", tokens);
        if (mainWindow?.isMinimized()) mainWindow.restore();
        mainWindow?.focus();
      })
      .catch((err) => {
        captureDesktopError(err, "auth", "deep_link_callback");
        const message = err instanceof Error ? err.message : "Sign-in failed";
        mainWindow?.webContents.send("orch:deep-link", {
          url,
          error: message,
        });
        if (mainWindow?.isMinimized()) mainWindow.restore();
        mainWindow?.focus();
      });
    return;
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    mainWindow.webContents.send("orch:deep-link", { url });
  } else {
    pendingDeepLink = url;
  }
}

function ensureBackendServer(): Promise<{ baseUrl: string; token: string }> {
  if (localServerReadyPromise && backendProc) {
    return localServerReadyPromise;
  }
  if (!authVault) {
    return Promise.reject(new Error("Auth vault not initialized"));
  }

  const vault = authVault;
  const localToken = randomBytes(24).toString("hex");
  const proc = utilityProcess.fork(join(__dirname, "utility.mjs"), [], {
    serviceName: "orch-host",
  });
  backendProc = proc;

  localServerReadyPromise = new Promise<{ baseUrl: string; token: string }>(
    (resolve, reject) => {
      let settled = false;

      proc.on("message", (msg: unknown) => {
        const data = msg as {
          type?: string;
          requestId?: number;
          port?: number;
          context?: string;
          name?: string;
          message?: string;
          stack?: string;
          extra?: Record<string, unknown>;
        };
        if (data?.type === "server-ready" && typeof data.port === "number") {
          settled = true;
          Sentry.addBreadcrumb({
            category: "utility",
            message: "Local utility server ready",
            data: { port: data.port },
            level: "info",
          });
          resolve({
            baseUrl: `http://127.0.0.1:${data.port}`,
            token: localToken,
          });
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
        } else if (data?.type === "request-auth-refresh") {
          void vault.refresh().then((refreshed) => {
            const current = vault.getTokens();
            syncMainSentryUser(refreshed ?? current);
            proc.postMessage({
              type: "auth-tokens-reply",
              requestId: data.requestId,
              tokens: refreshed ?? current,
            });
            if (refreshed || current === null) {
              mainWindow?.webContents.send("orch:auth-updated", refreshed ?? null);
            }
          });
        }
      });

      proc.on("exit", (code) => {
        if (backendProc === proc) {
          backendProc = null;
          localServerReadyPromise = null;
        }
        if (!settled) {
          settled = true;
          reject(new Error(`Utility server exited unexpectedly (${code})`));
        } else if (!isQuitting && code !== 0) {
          captureDesktopError(
            new Error(`Utility server exited unexpectedly (${code})`),
            "utility",
            "unexpected_exit",
            { exitCode: code },
          );
        }
      });
    },
  );

  proc.postMessage({
    type: "init",
    dbPath: join(app.getPath("userData"), "orch.sqlite"),
    uploadsDir: join(app.getPath("userData"), "uploads"),
    scratchDir: join(app.getPath("userData"), "scratch"),
    migrationsDir: app.isPackaged
      ? join(process.resourcesPath, "drizzle/sqlite")
      : join(app.getAppPath(), "../../packages/core/drizzle/sqlite"),
    cloudApiUrl: process.env.VITE_CLOUD_API_URL?.trim() || DEFAULT_CLOUD_API_URL,
    localToken,
    tokens: vault.getTokens(),
  });

  return localServerReadyPromise;
}

function registerRendererProtocol(): void {
  const rootPrefix = RENDERER_DIST_DIR.endsWith(sep)
    ? RENDERER_DIST_DIR
    : `${RENDERER_DIST_DIR}${sep}`;

  protocol.handle("orch", (request) => {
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
    const targetPath = resolve(RENDERER_DIST_DIR, relPath);
    if (targetPath !== RENDERER_DIST_DIR && !targetPath.startsWith(rootPrefix)) {
      return new Response("Forbidden", { status: 403 });
    }
    if (!existsSync(targetPath)) {
      return new Response("Not Found", { status: 404 });
    }
    return net.fetch(pathToFileURL(targetPath).href);
  });
}

const TITLEBAR_BG = "#0a0909";
const TITLEBAR_HEIGHT = 40;
const TITLEBAR_SYMBOL_ACTIVE = "#a09b98";
const TITLEBAR_SYMBOL_INACTIVE = "#706b68";

function createWindow(): void {
  const isMac = process.platform === "darwin";

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 880,
    minHeight: 480,
    show: false,
    paintWhenInitiallyHidden: true,
    backgroundColor: TITLEBAR_BG,
    title: "Orch",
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
    if (pendingDeepLink) {
      const next = pendingDeepLink;
      pendingDeepLink = null;
      handleDeepLink(next);
    }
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
    if (/^https?:\/\//i.test(url)) {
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
  app.setAsDefaultProtocolClient("orch");

  app.on("second-instance", (_event, argv) => {
    const deep = argv.find((a) => a.startsWith("orch://"));
    if (deep) handleDeepLink(deep);
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleDeepLink(url);
  });

  app.whenReady().then(() => {
    nativeTheme.themeSource = "dark";
    if (process.platform === "win32") {
      app.setAppUserModelId("dev.orch.desktop");
    }
    if (process.platform !== "darwin") {
      Menu.setApplicationMenu(null);
    }
    registerRendererProtocol();
    authVault = new DesktopAuthVault();
    syncMainSentryUser(authVault.getTokens());
    const initialDeep = process.argv.find((a) => a.startsWith("orch://"));
    if (initialDeep) pendingDeepLink = initialDeep;

    void ensureBackendServer().catch((err) => {
      captureDesktopError(err, "utility", "boot");
    });

    ipcMain.handle("orch:local-server-config", () => ensureBackendServer());

    ipcMain.handle("auth:get", () => authVault?.getTokens() ?? null);
    ipcMain.handle("auth:open-signin", async () => {
      await authVault?.openSignIn();
      return true;
    });
    ipcMain.handle("auth:refresh", async () => {
      if (!authVault) return null;
      const refreshed = await authVault.refresh();
      const current = authVault.getTokens();
      if (refreshed) {
        syncMainSentryUser(refreshed);
        backendProc?.postMessage({ type: "auth-tokens", tokens: refreshed });
        mainWindow?.webContents.send("orch:auth-updated", refreshed);
        return refreshed;
      }
      if (current === null) {
        syncMainSentryUser(null);
        backendProc?.postMessage({ type: "auth-tokens", tokens: null });
        mainWindow?.webContents.send("orch:auth-updated", null);
      }
      return null;
    });
    ipcMain.handle("auth:clear", () => {
      authVault?.clear();
      syncMainSentryUser(null);
      backendProc?.postMessage({ type: "auth-tokens", tokens: null });
      mainWindow?.webContents.send("orch:auth-updated", null);
      return true;
    });

    ipcMain.handle("dialog:pick-directory", async () => {
      if (!mainWindow) return null;
      const res = await dialog.showOpenDialog(mainWindow, {
        properties: ["openDirectory", "createDirectory"],
      });
      return res.canceled ? null : (res.filePaths[0] ?? null);
    });

    ipcMain.handle("dialog:resolve-directory", (_event, rawPath: string) =>
      resolveLocalDirectory(rawPath),
    );

    ipcMain.handle("shell:open-external", async (_event, url: string) => {
      if (/^(https?|orch|mailto):/i.test(url)) {
        await shell.openExternal(url);
      }
      return true;
    });

    ipcMain.handle("updater:check", async () => {
      if (!app.isPackaged) {
        return { status: "idle" };
      }
      try {
        if (process.platform === "darwin") {
          const res = await net.fetch(WINDOWS_LATEST_YML_URL, {
            headers: { "cache-control": "no-cache" },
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

  app.on("before-quit", () => {
    isQuitting = true;
    backendProc?.postMessage({ type: "shutdown" });
  });
}
