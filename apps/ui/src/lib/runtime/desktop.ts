import {
  createOrchClient,
  LOCAL_DEFAULT_WORKSPACE,
  type DesktopAuthTokens,
  type TerminalClientFrameDto,
  type TerminalServerFrameDto,
} from "@orch/api-client";
import type {
  TauriGlobalApi,
  TauriUpdaterPayload,
  TauriWindowStatePayload,
} from "../../vite-env";
import { captureSentryError, captureSentryMessage } from "../sentry";
import { errorMessage } from "../utils";
import type { AppRuntime, UpdaterStatusSnapshot } from "./types";

const UTF8_ENCODER = new TextEncoder();
const LOOPBACK_ORIGIN_PLACEHOLDER = "http://orch.local";

function getTauri(): TauriGlobalApi {
  const tauri = typeof window !== "undefined" ? window.__TAURI__ : undefined;
  if (!tauri?.core?.invoke || !tauri?.event?.listen) {
    throw new Error("Tauri runtime API unavailable");
  }
  return tauri;
}

function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return getTauri().core.invoke<T>(cmd, args);
}

function listenTauri<T>(event: string, handler: (payload: T) => void): () => void {
  let cancelled = false;
  let unlistenFn: (() => void) | null = null;
  void getTauri()
    .event.listen<T>(event, (ev) => {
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
      captureSentryError(err, { area: "desktop", action: `listen_${event}` });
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

  let localBaseUrlPromise: Promise<string> | null = null;
  const activeTerminals = new Map<string, WebSocket>();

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

  function getLocalBaseUrl(): Promise<string> {
    if (!localBaseUrlPromise) {
      localBaseUrlPromise = invokeTauri<string>("get_local_api_base_url").catch((err) => {
        localBaseUrlPromise = null;
        throw err;
      });
    }
    return localBaseUrlPromise;
  }

  const localLoopbackFetch: typeof globalThis.fetch = async (input, init) => {
    const baseUrl = await getLocalBaseUrl();
    if (typeof input === "string") {
      const target = input.startsWith(LOOPBACK_ORIGIN_PLACEHOLDER)
        ? `${baseUrl}${input.slice(LOOPBACK_ORIGIN_PLACEHOLDER.length)}`
        : input.startsWith("/")
          ? `${baseUrl}${input}`
          : input;
      return globalThis.fetch(target, init);
    }
    if (input instanceof URL) {
      const href = input.toString();
      const target = href.startsWith(LOOPBACK_ORIGIN_PLACEHOLDER)
        ? `${baseUrl}${href.slice(LOOPBACK_ORIGIN_PLACEHOLDER.length)}`
        : href;
      return globalThis.fetch(target, init);
    }
    if (input.url.startsWith(LOOPBACK_ORIGIN_PLACEHOLDER)) {
      const rewrittenUrl = `${baseUrl}${input.url.slice(LOOPBACK_ORIGIN_PLACEHOLDER.length)}`;
      const body =
        input.method === "GET" || input.method === "HEAD"
          ? undefined
          : await input.arrayBuffer();
      return globalThis.fetch(rewrittenUrl, {
        method: input.method,
        headers: input.headers,
        body,
        signal: init?.signal ?? input.signal,
        credentials: input.credentials,
      });
    }
    return globalThis.fetch(input, init);
  };

  return {
    kind: "desktop",
    target: "local",
    apiBaseUrl: LOOPBACK_ORIGIN_PLACEHOLDER,
    fetch: localLoopbackFetch,
    api: createOrchClient({
      baseUrl: LOOPBACK_ORIGIN_PLACEHOLDER,
      getToken: () => null,
      fetch: localLoopbackFetch,
    }),
    isMac,
    isWin,
    supportsUpdater: true,
    showTrafficSpacer: isMac,
    showWindowBrand: !isMac,
    defaultScratchPath: LOCAL_DEFAULT_WORKSPACE,
    signInSubtitle:
      "Your AI software engineer on the desktop. Sign in to plan, build and ship.",
    sentryRelease: `orch-desktop@${__ORCH_APP_VERSION__}`,
    sentryPlatform: "desktop",
    sentryRuntime: "tauri-webview",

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

      let resizeTimer: number | undefined;
      window.addEventListener(
        "resize",
        () => {
          if (!root.dataset.resizing) root.dataset.resizing = "true";
          window.clearTimeout(resizeTimer);
          resizeTimer = window.setTimeout(() => {
            delete root.dataset.resizing;
          }, 140);
        },
        { passive: true },
      );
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
      const baseUrl = await getLocalBaseUrl();
      const wsBase = baseUrl.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
      const url = new URL(`${wsBase}/v1/terminal/ws`);
      url.searchParams.set("workspaceUri", workspaceUri);
      url.searchParams.set("cols", String(cols));
      url.searchParams.set("rows", String(rows));

      const ws = new WebSocket(url.toString());
      ws.binaryType = "arraybuffer";
      activeTerminals.set(termId, ws);

      const decoder = new TextDecoder("utf-8", { fatal: false });
      let opened = false;
      let exited = false;

      await new Promise<void>((resolve, reject) => {
        const settleReject = (message: string) => {
          if (activeTerminals.get(termId) === ws) {
            activeTerminals.delete(termId);
          }
          reject(new Error(message));
        };

        ws.onopen = () => {
          opened = true;
          resolve();
        };
        ws.onerror = () => {
          if (!opened) {
            settleReject("Terminal WebSocket connection failed");
          } else {
            onEvent({ type: "error", message: "Terminal WebSocket error" });
          }
        };
        ws.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            const text = decoder.decode(ev.data, { stream: true });
            if (text) onEvent({ type: "data", data: text });
          } else if (typeof ev.data === "string") {
            try {
              const frame = JSON.parse(ev.data) as TerminalServerFrameDto;
              if (frame.type === "exit") {
                exited = true;
                const trailing = decoder.decode();
                if (trailing) onEvent({ type: "data", data: trailing });
                onEvent({ type: "exit", code: frame.code });
              } else if (frame.type === "error") {
                onEvent({ type: "error", message: frame.message });
              }
            } catch {
              onEvent({ type: "data", data: ev.data });
            }
          }
        };
        ws.onclose = () => {
          if (activeTerminals.get(termId) === ws) {
            activeTerminals.delete(termId);
          }
          if (!opened) {
            settleReject("Terminal WebSocket closed before connecting");
            return;
          }
          const trailing = decoder.decode();
          if (trailing) onEvent({ type: "data", data: trailing });
          if (!exited) {
            exited = true;
            onEvent({ type: "exit", code: null });
          }
        };
      });
    },

    async terminalWrite(termId, data) {
      const ws = activeTerminals.get(termId);
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(UTF8_ENCODER.encode(data));
      }
    },

    async terminalResize(termId, cols, rows) {
      const ws = activeTerminals.get(termId);
      if (ws?.readyState === WebSocket.OPEN) {
        const frame: TerminalClientFrameDto = { type: "resize", cols, rows };
        ws.send(JSON.stringify(frame));
      }
    },

    async terminalClose(termId) {
      const ws = activeTerminals.get(termId);
      if (!ws) return;
      activeTerminals.delete(termId);
      ws.close();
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
          captureSentryMessage(message, {
            area: "auth",
            action: "desktop_loopback_error",
            level: "error",
          });
          callbacks.onAuthError(message);
        });

        unsubAuth = listenTauri<DesktopAuthTokens | null>("orch:auth-updated", (tokens) => {
          if (!tokens) {
            callbacks.onSessionRevoked();
          } else {
            void callbacks.onAuthenticated(tokens.user).catch((err) => {
              captureSentryError(err, { area: "auth", action: "desktop_finalize_user" });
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
                captureSentryError(err, { area: "auth", action: "desktop_refresh_init" });
              }
            }
            await callbacks.onAuthenticated(active.user);
            return;
          }
        } catch (e) {
          captureSentryError(e, { area: "auth", action: "desktop_initialize" });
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
            minimize: () => getTauri().window.getCurrentWindow().minimize(),
            toggleMaximize: () => getTauri().window.getCurrentWindow().toggleMaximize(),
            close: () => getTauri().window.getCurrentWindow().close(),
          },
        }
      : {}),
  };
}
