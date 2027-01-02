import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createOrchClient, DEFAULT_CLOUD_API_URL, type DesktopAuthTokens } from "@orch/api-client";
import { getClientConstants } from "@orch/api-client/core";
import * as Sentry from "@sentry/react";
import type { TauriUpdaterPayload, TauriWindowStatePayload } from "../../vite-env";
import { errorMessage } from "../utils";
import { createWebSocketTerminalTransport } from "./terminal";
import type { AppRuntime, UpdaterStatusSnapshot } from "./types";

interface LocalApiInfo {
  baseUrl: string;
  token: string;
}

const LOOPBACK_ORIGIN_PLACEHOLDER = "http://orch.local";

function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return invoke<T>(cmd, args);
}

function listenTauri<T>(event: string, handler: (payload: T) => void): () => void {
  let cancelled = false;
  let unlistenFn: (() => void) | null = null;
  void listen<T>(event, (ev) => {
    if (!cancelled) handler(ev.payload);
  })
    .then((fn) => {
      if (cancelled) {
        fn();
      } else {
        unlistenFn = fn;
      }
    })
    .catch((err) => {
      Sentry.captureException(err, { tags: { area: "desktop", action: `listen_${event}` } });
    });

  return () => {
    cancelled = true;
    unlistenFn?.();
    unlistenFn = null;
  };
}

export function createDesktopRuntime(): AppRuntime {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isMac = /Macintosh|Mac OS X/.test(ua);
  const isWin = /Windows/.test(ua);
  const initialPlatform = isMac ? "darwin" : isWin ? "win32" : "linux";

  let localApiPromise: Promise<LocalApiInfo> | null = null;
  const terminal = createWebSocketTerminalTransport();

  let unsubAuth: (() => void) | null = null;
  let unsubAuthError: (() => void) | null = null;

  let updaterSnap: UpdaterStatusSnapshot = {
    status: "idle",
    version: "",
    percent: 0,
    error: null,
  };
  const updaterListeners = new Set<(snap: UpdaterStatusSnapshot) => void>();
  let updaterHooked = false;

  function emitUpdater(patch: Partial<UpdaterStatusSnapshot>): void {
    updaterSnap = { ...updaterSnap, ...patch };
    for (const cb of updaterListeners) cb(updaterSnap);
  }

  function mapUpdaterStatus(status: string): UpdaterStatusSnapshot["status"] {
    if (status === "downloaded") return "readyToRestart";
    if (status === "error") return "failed";
    return status as UpdaterStatusSnapshot["status"];
  }

  function getLocalApi(): Promise<LocalApiInfo> {
    if (!localApiPromise) {
      localApiPromise = invokeTauri<LocalApiInfo>("get_local_api").catch((err) => {
        localApiPromise = null;
        throw err;
      });
    }
    return localApiPromise;
  }

  const localLoopbackFetch: typeof globalThis.fetch = async (input, init) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!rawUrl.startsWith(LOOPBACK_ORIGIN_PLACEHOLDER)) {
      return globalThis.fetch(input, init);
    }
    const { baseUrl, token } = await getLocalApi();
    const targetUrl = `${baseUrl}${rawUrl.slice(LOOPBACK_ORIGIN_PLACEHOLDER.length)}`;
    if (typeof input === "string" || input instanceof URL) {
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return globalThis.fetch(targetUrl, { ...init, headers });
    }
    const headers = new Headers(init?.headers ?? input.headers);
    headers.set("Authorization", `Bearer ${token}`);
    const method = (init?.method ?? input.method).toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD";
    const body = !hasBody
      ? undefined
      : init?.body !== undefined
        ? init.body
        : input.body !== null
          ? await input.arrayBuffer()
          : undefined;
    return globalThis.fetch(targetUrl, {
      method,
      headers,
      body,
      signal: init?.signal ?? input.signal,
    });
  };

  const localLoopbackApi = createOrchClient({
    baseUrl: LOOPBACK_ORIGIN_PLACEHOLDER,
    getToken: () => null,
    fetch: localLoopbackFetch,
  });

  const desktopCloudApi = createOrchClient({
    baseUrl: DEFAULT_CLOUD_API_URL,
    getToken: () => invokeTauri<string | null>("get_cloud_token"),
  });

  return {
    kind: "desktop",
    supportsLocal: true,
    apiBaseUrl: LOOPBACK_ORIGIN_PLACEHOLDER,
    fetch: localLoopbackFetch,
    api: localLoopbackApi,
    localApi: localLoopbackApi,
    cloudApi: desktopCloudApi,
    isMac,
    isWin,
    supportsUpdater: true,
    showTrafficSpacer: isMac,
    showWindowBrand: !isMac,
    get defaultScratchPath() {
      return getClientConstants().localDefaultWorkspace;
    },
    signInSubtitle:
      "Your AI software engineer on the desktop. Sign in to plan, build and ship.",

    initWindowChrome() {
      const root = document.documentElement;
      root.dataset.desktop = "true";
      root.dataset.platform = initialPlatform;

      void invokeTauri<string>("get_platform")
        .then((platform) => {
          root.dataset.platform = platform;
        })
        .catch(() => {});

      listenTauri<TauriWindowStatePayload>(
        "orch:window-state",
        ({ maximized, fullscreen, focused }) => {
          if (maximized) root.dataset.maximized = "true";
          else delete root.dataset.maximized;
          if (fullscreen) root.dataset.fullscreen = "true";
          else delete root.dataset.fullscreen;
          if (focused) delete root.dataset.unfocused;
          else root.dataset.unfocused = "true";
        },
      );
    },

    setWindowTheme(theme) {
      void invokeTauri<void>("set_window_theme", { theme }).catch(() => {});
    },

    revealWindow() {
      void invokeTauri<void>("reveal_main_window").catch(() => {});
    },

    async openExternal(url) {
      await invokeTauri<void>("open_external", { url });
    },

    async prepareConnectorCallbackUrl() {
      return invokeTauri<string>("start_connector_oauth");
    },

    async openConnectorRedirect(url) {
      await invokeTauri<void>("open_external", { url });
    },

    async pickDirectory() {
      return invokeTauri<string | null>("pick_directory");
    },

    onConnectorCallback(cb) {
      return listenTauri<string>("orch:connector-callback", (query) => {
        cb(new URLSearchParams(query));
      });
    },

    onOpenThread(cb) {
      return listenTauri<string>("orch:open-thread", cb);
    },

    async openTerminal(termId, workspaceUri, cols, rows, onEvent) {
      const c = getClientConstants();
      if (
        workspaceUri === c.cloudDefaultWorkspace ||
        workspaceUri.startsWith(c.cloudWorkspacePrefix)
      ) {
        const { data, error } = await desktopCloudApi.POST("/v1/terminal/ticket");
        if (error || !data?.ticket) {
          throw new Error(errorMessage(error ?? "Failed to start cloud terminal session"));
        }
        await terminal.open(
          termId,
          { baseUrl: DEFAULT_CLOUD_API_URL, workspaceUri, cols, rows, ticket: data.ticket },
          onEvent,
        );
        return;
      }
      const { baseUrl, token } = await getLocalApi();
      await terminal.open(termId, { baseUrl, workspaceUri, cols, rows, token }, onEvent);
    },

    async terminalWrite(termId, data) {
      terminal.write(termId, data);
    },

    async terminalResize(termId, cols, rows) {
      terminal.resize(termId, cols, rows);
    },

    async terminalClose(termId) {
      terminal.close(termId);
    },

    navigation: {
      initialView: () => "chat",
      syncViewPath: () => {},
      consumeConnectorOAuthParams: () => null,
      consumeInitialThreadId: () => null,
    },

    auth: {
      async initialize(callbacks) {
        unsubAuth?.();
        unsubAuthError?.();

        unsubAuthError = listenTauri<string>("orch:auth-error", (message) => {
          Sentry.captureMessage(message, {
            level: "error",
            tags: { area: "auth", action: "desktop_loopback_error" },
          });
          callbacks.onAuthError(message);
        });

        unsubAuth = listenTauri<DesktopAuthTokens | null>("orch:auth-updated", (tokens) => {
          if (!tokens) {
            callbacks.onSessionRevoked();
          } else {
            void callbacks.onAuthenticated(tokens.user).catch((err) => {
              Sentry.captureException(err, { tags: { area: "auth", action: "desktop_finalize_user" } });
              callbacks.onAuthError(errorMessage(err));
            });
          }
        });

        try {
          const existing = await invokeTauri<DesktopAuthTokens | null>("get_auth_state");
          if (existing) {
            let active = existing;
            if (existing.expiresAt - Date.now() < 60_000) {
              try {
                const refreshed = await invokeTauri<DesktopAuthTokens | null>("refresh_auth");
                if (!refreshed) {
                  callbacks.onSignedOut(null);
                  return;
                }
                active = refreshed;
              } catch (err) {
                Sentry.captureException(err, { tags: { area: "auth", action: "desktop_refresh_init" } });
              }
            }
            await callbacks.onAuthenticated(active.user);
            return;
          }
        } catch (e) {
          Sentry.captureException(e, { tags: { area: "auth", action: "desktop_initialize" } });
          callbacks.onSignedOut(errorMessage(e));
          return;
        }

        callbacks.onSignedOut(null);
      },

      async signInWithGoogle() {
        await invokeTauri<boolean>("open_sign_in");
      },

      async signOut() {
        await invokeTauri<boolean>("clear_auth").catch(() => false);
      },
    },

    updater: {
      getSnapshot() {
        return updaterSnap;
      },
      subscribe(cb) {
        if (!updaterHooked) {
          updaterHooked = true;
          listenTauri<TauriUpdaterPayload>("orch:updater-status", (payload) => {
            emitUpdater({
              status: mapUpdaterStatus(payload.status),
              version: payload.version ?? updaterSnap.version,
              percent:
                typeof payload.percent === "number" ? payload.percent : updaterSnap.percent,
              error: payload.error ?? null,
            });
          });
        }
        updaterListeners.add(cb);
        return () => updaterListeners.delete(cb);
      },
      async start() {
        emitUpdater({ status: "checking", percent: 0, error: null });
        const res = await invokeTauri<TauriUpdaterPayload>("check_for_updates");
        if (updaterSnap.status !== "checking" && res.status !== "error") {
          return;
        }
        emitUpdater({
          status: mapUpdaterStatus(res.status),
          version: res.version ?? "",
          percent: res.percent ?? 0,
          error: res.error ?? null,
        });
      },
      async apply() {
        await invokeTauri<boolean>("install_update");
      },
    },
    ...(isWin
      ? {
          windowControls: {
            minimize: () => getCurrentWindow().minimize(),
            toggleMaximize: () => getCurrentWindow().toggleMaximize(),
            close: () => getCurrentWindow().close(),
          },
        }
      : {}),
  };
}
