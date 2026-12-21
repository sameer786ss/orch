import { createOrchClient } from "@orch/api-client";
import { LOCAL_DEFAULT_WORKSPACE } from "@orch/protocol";
import type { OrchDesktopBridge } from "../../vite-env";
import { captureSentryError, captureSentryMessage } from "../sentry";
import { errorMessage, newId } from "../utils";
import type { AppRuntime, TerminalEvent, UpdaterStatusSnapshot } from "./types";

type PortOutboundMessage =
  | {
      kind: "http-response";
      id: string;
      status: number;
      statusText: string;
      headers: [string, string][];
      hasBody: boolean;
    }
  | { kind: "http-chunk"; id: string; chunk: Uint8Array }
  | { kind: "http-end"; id: string }
  | { kind: "http-error"; id: string; message: string }
  | { kind: "term-event"; termId: string; event: TerminalEvent };

interface PendingHttpCall {
  resolveResponse: (res: Response) => void;
  rejectResponse: (err: Error) => void;
  streamController?: ReadableStreamDefaultController<Uint8Array>;
  settled: boolean;
  cleanup: () => void;
}

function getBridge(): OrchDesktopBridge {
  const bridge = typeof window !== "undefined" ? window.orchDesktop : undefined;
  if (!bridge?.isElectron) {
    throw new Error("Desktop bridge unavailable");
  }
  return bridge;
}

export function createDesktopRuntime(): AppRuntime {
  const platformName = getBridge().platform;
  const isMac = platformName === "darwin";
  const isWin = platformName === "win32";

  let localPortPromise: Promise<MessagePort> | null = null;
  const pendingHttpCalls = new Map<string, PendingHttpCall>();
  const localTerminalListeners = new Map<string, (ev: TerminalEvent) => void>();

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

  function resetLocalPort(reason: string): void {
    localPortPromise = null;
    const err = new Error(reason);
    for (const [id, pending] of pendingHttpCalls) {
      pendingHttpCalls.delete(id);
      pending.cleanup();
      if (!pending.settled) {
        pending.settled = true;
        pending.rejectResponse(err);
      } else {
        try {
          pending.streamController?.error(err);
        } catch {
        }
      }
    }
    for (const [termId, listener] of localTerminalListeners) {
      localTerminalListeners.delete(termId);
      listener({ type: "exit", code: null });
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("message", (event: MessageEvent) => {
      if (event.source === window && event.data?.type === "orch:utility-reset") {
        resetLocalPort("Local utility process restarted");
      }
    });
  }

  function handlePortMessage(msg: PortOutboundMessage): void {
    if (!msg || typeof msg !== "object") return;

    if (msg.kind === "term-event") {
      localTerminalListeners.get(msg.termId)?.(msg.event);
      if (msg.event.type === "exit") {
        localTerminalListeners.delete(msg.termId);
      }
      return;
    }

    const pending = pendingHttpCalls.get(msg.id);
    if (!pending) return;

    if (msg.kind === "http-response") {
      let body: ReadableStream<Uint8Array> | null = null;
      if (msg.hasBody) {
        body = new ReadableStream<Uint8Array>({
          start(controller) {
            pending.streamController = controller;
          },
          cancel() {
            pendingHttpCalls.delete(msg.id);
            pending.cleanup();
            void getLocalUtilityPort()
              .then((port) => port.postMessage({ kind: "http-abort", id: msg.id }))
              .catch(() => undefined);
          },
        });
      } else {
        pendingHttpCalls.delete(msg.id);
        pending.cleanup();
      }
      pending.settled = true;
      pending.resolveResponse(
        new Response(body, {
          status: msg.status,
          statusText: msg.statusText,
          headers: msg.headers,
        }),
      );
    } else if (msg.kind === "http-chunk") {
      pending.streamController?.enqueue(
        msg.chunk instanceof Uint8Array ? msg.chunk : new Uint8Array(msg.chunk),
      );
    } else if (msg.kind === "http-end") {
      pendingHttpCalls.delete(msg.id);
      pending.cleanup();
      try {
        pending.streamController?.close();
      } catch {
      }
    } else if (msg.kind === "http-error") {
      pendingHttpCalls.delete(msg.id);
      pending.cleanup();
      const err = new Error(msg.message);
      if (!pending.settled) {
        pending.settled = true;
        pending.rejectResponse(err);
      } else {
        try {
          pending.streamController?.error(err);
        } catch {
        }
      }
    }
  }

  function getLocalUtilityPort(): Promise<MessagePort> {
    if (localPortPromise) return localPortPromise;
    const bridge = getBridge();

    localPortPromise = new Promise<MessagePort>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        window.removeEventListener("message", onMessage);
        localPortPromise = null;
        reject(new Error("Timed out waiting for utility MessagePort"));
      }, 15_000);

      const onMessage = (event: MessageEvent) => {
        if (event.source !== window || event.data?.type !== "orch:utility-port") return;
        const port = event.ports[0];
        if (!port) return;
        window.clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        port.onmessage = (ev) => handlePortMessage(ev.data as PortOutboundMessage);
        port.onmessageerror = () => resetLocalPort("Utility MessagePort error");
        port.start();
        resolve(port);
      };

      window.addEventListener("message", onMessage);
      bridge.requestUtilityPort();
    });

    return localPortPromise;
  }

  const localPortFetch: typeof globalThis.fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const signal = req.signal || init?.signal;
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const port = await getLocalUtilityPort();
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    const id = newId();
    const hasBody = req.body !== null && req.method !== "GET" && req.method !== "HEAD";
    const body = hasBody ? new Uint8Array(await req.arrayBuffer()) : null;
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    return new Promise<Response>((resolve, reject) => {
      const onAbort = () => {
        pendingHttpCalls.delete(id);
        pending.cleanup();
        port.postMessage({ kind: "http-abort", id });
        const abortErr = new DOMException("Aborted", "AbortError");
        if (!pending.settled) {
          pending.settled = true;
          reject(abortErr);
        } else {
          try {
            pending.streamController?.error(abortErr);
          } catch {
          }
        }
      };

      const pending: PendingHttpCall = {
        resolveResponse: resolve,
        rejectResponse: reject,
        settled: false,
        cleanup: () => {
          signal?.removeEventListener("abort", onAbort);
        },
      };
      pendingHttpCalls.set(id, pending);

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      const payload = {
        kind: "http-request",
        id,
        method: req.method,
        url: req.url,
        headers: Array.from(req.headers.entries()),
        body,
      };

      if (body) {
        port.postMessage(payload, [body.buffer]);
      } else {
        port.postMessage(payload);
      }
    });
  };

  return {
    kind: "desktop",
    target: "local",
    apiBaseUrl: "http://orch.local",
    fetch: localPortFetch,
    api: createOrchClient({
      baseUrl: "http://orch.local",
      getToken: () => null,
      fetch: localPortFetch,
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
    sentryRuntime: "electron-renderer",

    initWindowChrome() {
      const root = document.documentElement;
      const bridge = getBridge();
      root.dataset.electron = "true";
      root.dataset.platform = bridge.platform;
      bridge.onWindowState(({ maximized, fullscreen, focused }) => {
        if (maximized) root.dataset.maximized = "true";
        else delete root.dataset.maximized;
        if (fullscreen) root.dataset.fullscreen = "true";
        else delete root.dataset.fullscreen;
        if (focused) delete root.dataset.unfocused;
        else root.dataset.unfocused = "true";
      });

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
      await getBridge().openExternal(url);
    },

    async prepareConnectorCallbackUrl() {
      return getBridge().startConnectorOAuth();
    },

    async openConnectorRedirect(url) {
      await getBridge().openExternal(url);
    },

    async pickDirectory() {
      return getBridge().pickDirectory();
    },

    onConnectorCallback(cb) {
      return getBridge().onConnectorCallback((query) => cb(new URLSearchParams(query)));
    },

    onOpenThread(cb) {
      return getBridge().onOpenThread(cb);
    },

    async openTerminal(termId, workspaceUri, cols, rows, onEvent) {
      const port = await getLocalUtilityPort();
      localTerminalListeners.set(termId, onEvent);
      port.postMessage({
        kind: "term-open",
        termId,
        workspaceUri,
        cols,
        rows,
      });
    },

    async terminalWrite(termId, data) {
      if (!localTerminalListeners.has(termId)) return;
      const port = await getLocalUtilityPort();
      port.postMessage({ kind: "term-write", termId, data });
    },

    async terminalResize(termId, cols, rows) {
      if (!localTerminalListeners.has(termId)) return;
      const port = await getLocalUtilityPort();
      port.postMessage({ kind: "term-resize", termId, cols, rows });
    },

    async terminalClose(termId) {
      if (!localTerminalListeners.delete(termId)) return;
      const port = await getLocalUtilityPort().catch(() => null);
      port?.postMessage({ kind: "term-close", termId });
    },

    navigation: {
      initialView: () => "chat",
      syncViewPath: () => {},
      consumeConnectorOAuthParams: () => null,
      consumeInitialThreadId: () => null,
    },

    auth: {
      async initialize(callbacks) {
        const bridge = getBridge();
        unsubAuth?.();
        unsubAuthError?.();

        unsubAuthError = bridge.onAuthError((message) => {
          captureSentryMessage(message, {
            area: "auth",
            action: "desktop_loopback_error",
            level: "error",
          });
          callbacks.onAuthError(message);
        });

        unsubAuth = bridge.onAuthUpdated((tokens) => {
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
          const existing = await bridge.getAuthState();
          if (existing) {
            let active = existing;
            if (existing.expiresAt - Date.now() < 60_000) {
              try {
                const refreshed = await bridge.refreshAuth();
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
        await getBridge().openSignIn();
      },

      async signOut() {
        await getBridge().clearAuth().catch(() => false);
      },
    },

    updater: {
      getSnapshot() {
        return updaterSnap;
      },
      subscribe(cb) {
        if (!updaterHooked) {
          updaterHooked = true;
          getBridge().onUpdaterStatus((payload) => {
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
        const res = await getBridge().checkForUpdates();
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
        await getBridge().installUpdate();
      },
    },
  };
}
