import { resolveLocalDirectory } from "@orch/core";
import { DEFAULT_CLOUD_API_URL } from "@orch/protocol";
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

app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-accelerated-2d-canvas");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
if (process.platform === "darwin") {
  app.commandLine.appendSwitch("use-angle", "metal");
  app.commandLine.appendSwitch("enable-zero-copy");
  app.commandLine.appendSwitch("enable-native-gpu-memory-buffers");
} else if (process.platform === "win32") {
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

Sentry.init({
  dsn: process.env.SENTRY_DSN?.trim(),
  beforeSend(event) {
    if (event.request?.headers) {
      delete event.request.headers.authorization;
    }
    return event;
  },
});

let mainWindow: BrowserWindow | null = null;
let backendProc: UtilityProcess | null = null;
let authVault: DesktopAuthVault | null = null;
let pendingDeepLink: string | null = null;
let localServerReadyPromise: Promise<{ baseUrl: string; token: string }> | null = null;

function handleDeepLink(url: string): void {
  if (!url.startsWith("orch://")) return;

  if (url.startsWith("orch://auth-callback") && authVault) {
    void authVault
      .completeCallback(url)
      .then((tokens) => {
        backendProc?.postMessage({ type: "auth-tokens", tokens });
        mainWindow?.webContents.send("orch:auth-updated", tokens);
        if (mainWindow?.isMinimized()) mainWindow.restore();
        mainWindow?.focus();
      })
      .catch((err) => {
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
        const data = msg as { type?: string; requestId?: number; port?: number };
        if (data?.type === "server-ready" && typeof data.port === "number") {
          settled = true;
          resolve({
            baseUrl: `http://127.0.0.1:${data.port}`,
            token: localToken,
          });
        } else if (data?.type === "request-auth-refresh") {
          void vault.refresh().then((refreshed) => {
            const current = vault.getTokens();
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

  void mainWindow.webContents.setVisualZoomLevelLimits(1, 1);

  const syncWindowState = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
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
    syncWindowState();
    if (pendingDeepLink) {
      const next = pendingDeepLink;
      pendingDeepLink = null;
      handleDeepLink(next);
    }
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
    const initialDeep = process.argv.find((a) => a.startsWith("orch://"));
    if (initialDeep) pendingDeepLink = initialDeep;

    void ensureBackendServer().catch(() => undefined);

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
        backendProc?.postMessage({ type: "auth-tokens", tokens: refreshed });
        mainWindow?.webContents.send("orch:auth-updated", refreshed);
        return refreshed;
      }
      if (current === null) {
        backendProc?.postMessage({ type: "auth-tokens", tokens: null });
        mainWindow?.webContents.send("orch:auth-updated", null);
      }
      return null;
    });
    ipcMain.handle("auth:clear", () => {
      authVault?.clear();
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
    backendProc?.postMessage({ type: "shutdown" });
  });
}
