import {
  CLOUD_DEFAULT_WORKSPACE,
  DEFAULT_CLOUD_API_URL,
  DEFAULT_WEB_APP_URL,
} from "@orch/protocol";
import {
  closeCloudTerminal,
  errorMessage,
  openCloudTerminal,
  resizeCloudTerminal,
  webSessionCloudApi,
  writeCloudTerminal,
} from "../media";
import { captureSentryError } from "../sentry";
import type { AppRuntime, RuntimeAppView } from "./types";

export function createWebRuntime(): AppRuntime {
  let pendingConnectorOAuthParams: URLSearchParams | null = null;
  let pendingInitialThreadId: string | null = null;

  return {
    kind: "web",
    target: "cloud",
    apiBaseUrl: DEFAULT_CLOUD_API_URL,
    fetch: (input, init) => globalThis.fetch(input, init),
    api: webSessionCloudApi,
    isMac:
      typeof navigator !== "undefined" &&
      /Macintosh|Mac OS X|iPhone|iPad|iPod/.test(navigator.userAgent),
    isWin: typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent),
    supportsUpdater: false,
    showTrafficSpacer: false,
    showWindowBrand: true,
    defaultScratchPath: CLOUD_DEFAULT_WORKSPACE,
    signInSubtitle:
      "Your AI software engineer in the cloud. Sign in to plan, build and ship.",
    sentryRelease: `orch@${__ORCH_APP_VERSION__}`,
    sentryPlatform: "web",
    sentryRuntime: "browser",

    initWindowChrome() {
      const root = document.documentElement;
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
      window.open(url, "_blank", "noopener,noreferrer");
    },

    async prepareConnectorCallbackUrl() {
      return "https://code.orch.live/?oauth=connector";
    },

    async openConnectorRedirect(url) {
      window.location.assign(url);
    },

    async pickDirectory() {
      return null;
    },

    onConnectorCallback() {
      return () => {};
    },

    onOpenThread(cb) {
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => {};
      const handler = (ev: MessageEvent) => {
        if (ev.data?.type === "orch:open-thread" && typeof ev.data.threadId === "string") {
          cb(ev.data.threadId);
        }
      };
      navigator.serviceWorker.addEventListener("message", handler);
      return () => navigator.serviceWorker.removeEventListener("message", handler);
    },

    async openTerminal(termId, workspaceUri, cols, rows, onEvent) {
      await openCloudTerminal(termId, workspaceUri, cols, rows, onEvent);
    },

    async terminalWrite(termId, data) {
      writeCloudTerminal(termId, data);
    },

    async terminalResize(termId, cols, rows) {
      resizeCloudTerminal(termId, cols, rows);
    },

    async terminalClose(termId) {
      closeCloudTerminal(termId);
    },

    navigation: {
      initialView(): RuntimeAppView {
        if (typeof window === "undefined") return "chat";
        const path = window.location.pathname.replace(/\/+$/, "").toLowerCase();
        const params = new URLSearchParams(window.location.search);
        if (params.get("oauth") === "connector") {
          pendingConnectorOAuthParams = new URLSearchParams(params.toString());
          try {
            window.history.replaceState(null, "", "/integrations");
          } catch {
          }
          return "integrations";
        }
        const threadId = params.get("thread")?.trim();
        if (threadId) {
          pendingInitialThreadId = threadId;
          try {
            window.history.replaceState(null, "", "/");
          } catch {
          }
        }
        return path === "/integrations" ? "integrations" : "chat";
      },

      syncViewPath(view: RuntimeAppView) {
        if (typeof window === "undefined") return;
        const targetPath = view === "integrations" ? "/integrations" : "/";
        if (window.location.pathname !== targetPath) {
          try {
            window.history.replaceState(null, "", targetPath);
          } catch {
          }
        }
      },

      consumeConnectorOAuthParams() {
        const params = pendingConnectorOAuthParams;
        pendingConnectorOAuthParams = null;
        return params;
      },

      consumeInitialThreadId() {
        const id = pendingInitialThreadId;
        pendingInitialThreadId = null;
        return id;
      },
    },

    auth: {
      async initialize(callbacks) {
        try {
          const { data, error, response } = await webSessionCloudApi.GET("/v1/auth/me");
          if (data) {
            await callbacks.onAuthenticated(data);
            return;
          }
          if (response.status === 401) {
            callbacks.onSignedOut(null);
            return;
          }
          callbacks.onSignedOut(errorMessage(error ?? "Unable to verify session"));
        } catch (e) {
          captureSentryError(e, { area: "auth", action: "web_initialize" });
          callbacks.onSignedOut(errorMessage(e));
        }
      },

      async signInWithGoogle() {
        const target = new URL("/signin", DEFAULT_WEB_APP_URL);
        target.searchParams.set("platform", "web");
        window.location.assign(target.toString());
      },

      async signOut() {
        await webSessionCloudApi.POST("/v1/auth/logout").catch(() => undefined);
      },

      clearCachedSession() {},
    },
  };
}
