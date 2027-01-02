import { createOrchClient, DEFAULT_CLOUD_API_URL } from "@orch/api-client";
import { getClientConstants } from "@orch/api-client/core";
import * as Sentry from "@sentry/react";
import { errorMessage } from "../utils";
import { createWebSocketTerminalTransport } from "./terminal";
import type { AppRuntime, RuntimeAppView } from "./types";

export function createWebRuntime(): AppRuntime {
  let pendingConnectorOAuthParams: URLSearchParams | null = null;
  let pendingInitialThreadId: string | null = null;
  const terminal = createWebSocketTerminalTransport();

  const webSessionCloudApi = createOrchClient({
    baseUrl: DEFAULT_CLOUD_API_URL,
    getToken: () => null,
    credentials: "include",
  });

  return {
    kind: "web",
    supportsLocal: false,
    apiBaseUrl: DEFAULT_CLOUD_API_URL,
    fetch: (input, init) => globalThis.fetch(input, init),
    api: webSessionCloudApi,
    localApi: null,
    cloudApi: webSessionCloudApi,
    isMac:
      typeof navigator !== "undefined" &&
      /Macintosh|Mac OS X|iPhone|iPad|iPod/.test(navigator.userAgent),
    isWin: typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent),
    supportsUpdater: false,
    showTrafficSpacer: false,
    showWindowBrand: true,
    get defaultScratchPath() {
      return getClientConstants().cloudDefaultWorkspace;
    },
    signInSubtitle:
      "Your AI software engineer in the cloud. Sign in to plan, build and ship.",

    initWindowChrome() {},

    setWindowTheme(theme) {
      const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
      for (const meta of metas) {
        if (theme === "system") {
          meta.media =
            meta.content === "#0c0b0a"
              ? "(prefers-color-scheme: dark)"
              : "(prefers-color-scheme: light)";
        } else if (
          (theme === "dark" && meta.content === "#0c0b0a") ||
          (theme === "light" && meta.content === "#f0edea")
        ) {
          meta.media = "all";
        } else {
          meta.media = "not all";
        }
      }
    },

    revealWindow() {},

    async openExternal(url) {
      window.open(url, "_blank", "noopener,noreferrer");
    },

    async prepareConnectorCallbackUrl() {
      const base =
        typeof window !== "undefined"
          ? window.location.origin
          : getClientConstants().defaultAppUrl;
      return `${base}/?oauth=connector`;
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
      await terminal.open(
        termId,
        { baseUrl: DEFAULT_CLOUD_API_URL, workspaceUri, cols, rows },
        onEvent,
      );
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
          Sentry.captureException(e, { tags: { area: "auth", action: "web_initialize" } });
          callbacks.onSignedOut(errorMessage(e));
        }
      },

      async signInWithGoogle() {
        const target = new URL("/signin", getClientConstants().defaultWebAppUrl);
        target.searchParams.set("platform", "web");
        window.location.assign(target.toString());
      },

      async signOut() {
        await webSessionCloudApi.POST("/v1/auth/logout").catch(() => undefined);
      },
    },
  };
}
