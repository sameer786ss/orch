import {
  CLOUD_DEFAULT_WORKSPACE,
  createOrchClient,
  DEFAULT_APP_URL,
  DEFAULT_CLOUD_API_URL,
  DEFAULT_WEB_APP_URL,
  type TerminalClientFrameDto,
  type TerminalServerFrameDto,
} from "@orch/api-client";
import { captureSentryError } from "../sentry";
import { errorMessage } from "../utils";
import type { AppRuntime, RuntimeAppView } from "./types";

const UTF8_ENCODER = new TextEncoder();

export function createWebRuntime(): AppRuntime {
  let pendingConnectorOAuthParams: URLSearchParams | null = null;
  let pendingInitialThreadId: string | null = null;
  const activeCloudTerminals = new Map<string, WebSocket>();

  const webSessionCloudApi = createOrchClient({
    baseUrl: DEFAULT_CLOUD_API_URL,
    getToken: () => null,
    credentials: "include",
  });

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
    sentryRelease: `orch-web@${__ORCH_APP_VERSION__}`,
    sentryPlatform: "web",
    sentryRuntime: "browser",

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
      const base = typeof window !== "undefined" ? window.location.origin : DEFAULT_APP_URL;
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
      const wsBase = DEFAULT_CLOUD_API_URL.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
      const url = new URL(`${wsBase}/v1/terminal/ws`);
      url.searchParams.set("workspaceUri", workspaceUri);
      url.searchParams.set("cols", String(cols));
      url.searchParams.set("rows", String(rows));

      const ws = new WebSocket(url.toString());
      ws.binaryType = "arraybuffer";
      activeCloudTerminals.set(termId, ws);

      const decoder = new TextDecoder("utf-8", { fatal: false });
      let opened = false;
      let exited = false;

      await new Promise<void>((resolve, reject) => {
        const settleReject = (message: string) => {
          if (activeCloudTerminals.get(termId) === ws) {
            activeCloudTerminals.delete(termId);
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
          if (activeCloudTerminals.get(termId) === ws) {
            activeCloudTerminals.delete(termId);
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
      const ws = activeCloudTerminals.get(termId);
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(UTF8_ENCODER.encode(data));
      }
    },

    async terminalResize(termId, cols, rows) {
      const ws = activeCloudTerminals.get(termId);
      if (ws?.readyState === WebSocket.OPEN) {
        const frame: TerminalClientFrameDto = { type: "resize", cols, rows };
        ws.send(JSON.stringify(frame));
      }
    },

    async terminalClose(termId) {
      const ws = activeCloudTerminals.get(termId);
      if (!ws) return;
      activeCloudTerminals.delete(termId);
      ws.close();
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
    },
  };
}
