import * as Sentry from "@sentry/react";
import type { AuthUserDto } from "../generated";
import { getBasename } from "../utils";
import {
  clearStoredAuth,
  consumePendingPkce,
  loadStoredAuth,
  savePendingPkce,
  saveStoredAuth,
} from "./authStore";
import { FIREBASE_API_KEY, WEB_API_BASE_URL, WEB_SENTRY_DSN, WEB_SIGNIN_BASE_URL } from "./env";
import { startPcm16Capture, type PcmCaptureHandle } from "./pcmAudioWorklet";
import type {
  DictationEvent,
  DictationStreamBridge,
  PlatformAttachmentInput,
  PlatformEventName,
  PlatformEvents,
  PlatformShell,
  UserDisplay,
} from "./types";
import { getOrchWorker } from "./workerClient";

const OAUTH_CHANNEL = "orch-oauth";
const OAUTH_STORAGE_KEY = "orch:oauth:last";
const OAUTH_PENDING_SESSION_KEY = "orch:oauth:pending";
const OAUTH_MAX_AGE_MS = 30_000;
const TOKEN_REFRESH_SKEW_SECS = 120;
const DEFAULT_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "heic", "heif"]);

interface OAuthOutcomePayload {
  kind: "connector";
  error?: string | null;
  ts?: number;
  nonce?: string;
}

function userDisplayFromDto(user: AuthUserDto): UserDisplay {
  const displayName =
    user.displayName?.trim() || user.email?.split("@")[0]?.trim() || "there";
  return {
    id: user.id,
    email: user.email ?? null,
    displayName,
    avatarUrl: user.photoUrl?.trim() || null,
    initial: displayName.charAt(0).toUpperCase() || "?",
  };
}

function renderPopupCloseFallback(title: string, message: string) {
  const root = document.getElementById("root");
  if (!root) return;
  root.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.style.cssText =
    "min-height:100vh;display:grid;place-items:center;padding:24px;background:#0a0a0c;color:#f4f4f5;font-family:system-ui,-apple-system,sans-serif;";
  const card = document.createElement("div");
  card.style.cssText =
    "max-width:400px;width:100%;padding:24px;border-radius:14px;border:1px solid #27272a;background:#121216;";
  const h = document.createElement("h2");
  h.textContent = title;
  h.style.cssText = "margin:0 0 8px;font-size:18px;font-weight:600;";
  const p = document.createElement("p");
  p.textContent = message;
  p.style.cssText = "margin:0 0 16px;font-size:14px;line-height:1.5;color:#a1a1aa;";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "Close window";
  btn.style.cssText =
    "padding:8px 14px;border-radius:8px;border:1px solid #f4f4f5;background:#f4f4f5;color:#09090b;font-size:13px;font-weight:500;cursor:pointer;";
  btn.onclick = () => window.close();
  card.append(h, p, btn);
  wrap.append(card);
  root.append(wrap);
}

export function createWebShell(): PlatformShell {
  let currentUser: UserDisplay | null = null;
  let cachedIdToken: string | null = null;
  let cachedTokenExp = 0;
  let refreshToken: string | null = null;
  let refreshInFlight: Promise<string> | null = null;
  let authReadyPromise: Promise<UserDisplay | null> | null = null;
  let oauthListenersInitialized = false;
  let popupWatchTimer: number | null = null;
  let lastOAuthDispatchedAt = 0;
  let emitFn: <K extends PlatformEventName>(name: K, payload: PlatformEvents[K]) => void = () => {};
  const seenOAuthNonces = new Set<string>();
  const pendingOAuthOutcomes = new Map<"connector", OAuthOutcomePayload>();

  let activeDictation: {
    capture: PcmCaptureHandle;
    bridge: DictationStreamBridge;
  } | null = null;

  function requireGatewayBaseUrl(): string {
    if (!WEB_API_BASE_URL) {
      throw new Error("Missing VITE_GCP_FUNCTIONS_URL configuration.");
    }
    return WEB_API_BASE_URL;
  }

  const worker = () => getOrchWorker(requireGatewayBaseUrl());

  function dispatchOAuthOutcome(payload: OAuthOutcomePayload, queueIfUnbound = false) {
    if (payload.ts && Date.now() - payload.ts > OAUTH_MAX_AGE_MS) return;
    if (payload.nonce) {
      if (seenOAuthNonces.has(payload.nonce)) return;
      seenOAuthNonces.add(payload.nonce);
      if (seenOAuthNonces.size > 50) {
        const oldest = seenOAuthNonces.values().next().value;
        if (oldest) seenOAuthNonces.delete(oldest);
      }
    }
    lastOAuthDispatchedAt = Date.now();
    if (queueIfUnbound) {
      pendingOAuthOutcomes.set(payload.kind, payload);
      return;
    }
    pendingOAuthOutcomes.delete(payload.kind);
    emitFn("connector-changed", { error: payload.error ?? null });
  }

  function consumeOAuthReturn(): boolean {
    try {
      const pendingRaw = sessionStorage.getItem(OAUTH_PENDING_SESSION_KEY);
      if (pendingRaw) {
        sessionStorage.removeItem(OAUTH_PENDING_SESSION_KEY);
        const parsed = JSON.parse(pendingRaw) as OAuthOutcomePayload;
        if (parsed.kind === "connector") dispatchOAuthOutcome(parsed, true);
      }
    } catch {
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("oauth") !== "connector") return false;
    const error =
      params.get("status") === "success"
        ? null
        : params.get("message") || "The connector sign-in was not completed.";
    const payload: OAuthOutcomePayload = {
      kind: "connector",
      error,
      ts: Date.now(),
      nonce: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    window.history.replaceState(null, "", window.location.pathname);

    try {
      const bc = new BroadcastChannel(OAUTH_CHANNEL);
      bc.postMessage(payload);
      bc.close();
    } catch {
    }
    try {
      localStorage.setItem(OAUTH_STORAGE_KEY, JSON.stringify(payload));
    } catch {
    }

    if (window.name === "orch-oauth" || window.opener) {
      renderPopupCloseFallback(
        error ? "Authorization not completed" : "Integration connected",
        error
          ? `${error} You can close this window.`
          : "Orch Web has been updated. You can close this window.",
      );
      window.close();
      return true;
    }
    dispatchOAuthOutcome(payload, true);
    return false;
  }

  function initOAuthListeners() {
    if (oauthListenersInitialized) return;
    oauthListenersInitialized = true;
    if (typeof BroadcastChannel !== "undefined") {
      const bc = new BroadcastChannel(OAUTH_CHANNEL);
      bc.onmessage = (event) => {
        if (event.data?.kind === "connector") {
          dispatchOAuthOutcome(event.data as OAuthOutcomePayload);
        }
      };
    }
    window.addEventListener("storage", (event) => {
      if (event.key !== OAUTH_STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as OAuthOutcomePayload;
        if (parsed.kind === "connector") dispatchOAuthOutcome(parsed);
      } catch {
      }
    });
  }

  async function refreshIdTokenLocked(): Promise<string> {
    if (!refreshToken) {
      throw new Error("You are signed out. Sign in again to continue.");
    }
    if (!FIREBASE_API_KEY) {
      throw new Error("Authentication configuration is missing.");
    }
    const refreshed = await worker().refreshAuthToken(FIREBASE_API_KEY, refreshToken);
    cachedIdToken = refreshed.idToken;
    cachedTokenExp = (await worker().jwtExpiry(refreshed.idToken)) ?? 0;
    await worker().setCloudToken(refreshed.idToken);
    if (refreshed.refreshToken && refreshed.refreshToken !== refreshToken) {
      refreshToken = refreshed.refreshToken;
      if (currentUser) {
        await saveStoredAuth({
          refreshToken,
          user: {
            id: currentUser.id,
            email: currentUser.email,
            displayName: currentUser.displayName,
            photoUrl: currentUser.avatarUrl,
          },
        });
      }
    }
    return refreshed.idToken;
  }

  async function hydrateAuth(): Promise<UserDisplay | null> {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code")?.trim();
    const state = url.searchParams.get("state")?.trim();
    if (url.pathname === "/auth-callback" || (code && state)) {
      window.history.replaceState(null, "", "/");
      const pending = consumePendingPkce();
      if (!code || !state || !pending || pending.state !== state) {
        queueMicrotask(() =>
          emitFn("auth-error", { error: "Sign-in state mismatch. Please try again." }),
        );
      } else {
        try {
          const exchanged = await worker().exchangeAuthCode(code, pending.codeVerifier);
          cachedIdToken = exchanged.idToken;
          cachedTokenExp = (await worker().jwtExpiry(exchanged.idToken)) ?? 0;
          await worker().setCloudToken(exchanged.idToken);
          refreshToken = exchanged.refreshToken;
          currentUser = userDisplayFromDto(exchanged.user);
          await saveStoredAuth({ refreshToken: exchanged.refreshToken, user: exchanged.user });
          queueMicrotask(() => emitFn("auth-changed", { user: currentUser, error: null }));
          return currentUser;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          queueMicrotask(() => emitFn("auth-error", { error: message }));
        }
      }
    }

    const stored = await loadStoredAuth();
    if (!stored?.refreshToken || !stored.user?.id) {
      currentUser = null;
      return null;
    }
    refreshToken = stored.refreshToken;
    currentUser = userDisplayFromDto(stored.user);
    try {
      await refreshIdTokenLocked();
      return currentUser;
    } catch {
      refreshToken = null;
      cachedIdToken = null;
      currentUser = null;
      await clearStoredAuth();
      return null;
    }
  }

  return {
    isWeb: true,
    platformTag: "web",

    initApp(emit) {
      emitFn = emit;
      if (consumeOAuthReturn()) return false;
      if (WEB_SENTRY_DSN) {
        Sentry.init({ dsn: WEB_SENTRY_DSN, environment: import.meta.env.MODE });
      }
      initOAuthListeners();
      const maybeRefreshToken = () => {
        if (!refreshToken || refreshInFlight) return;
        const now = Math.floor(Date.now() / 1000);
        if (!cachedIdToken || cachedTokenExp <= now + TOKEN_REFRESH_SKEW_SECS) {
          refreshInFlight = refreshIdTokenLocked().finally(() => {
            refreshInFlight = null;
          });
          void refreshInFlight.catch(() => {});
        }
      };
      window.setInterval(maybeRefreshToken, 60_000);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") maybeRefreshToken();
      });
      return true;
    },

    async showMainWindow() {},
    getWindowControls: () => null,

    async subscribeShellEvent(name) {
      if (name === "connector-changed") {
        const pending = pendingOAuthOutcomes.get("connector");
        if (pending) {
          pendingOAuthOutcomes.delete("connector");
          queueMicrotask(() => dispatchOAuthOutcome(pending));
        }
      }
      return () => {};
    },

    async getGatewayToken(forceRefresh = false) {
      if (!authReadyPromise) {
        authReadyPromise = hydrateAuth();
      }
      await authReadyPromise;
      const now = Math.floor(Date.now() / 1000);
      if (!forceRefresh && cachedIdToken && cachedTokenExp > now + TOKEN_REFRESH_SKEW_SECS) {
        return cachedIdToken;
      }
      if (!refreshInFlight) {
        refreshInFlight = refreshIdTokenLocked().finally(() => {
          refreshInFlight = null;
        });
      }
      return refreshInFlight;
    },

    getCurrentUserId: () => currentUser?.id ?? null,

    async getAuthUser() {
      if (!authReadyPromise) {
        authReadyPromise = hydrateAuth();
      }
      return authReadyPromise;
    },

    async signInWithGoogle() {
      const pkce = await worker().generatePkce();
      savePendingPkce({ codeVerifier: pkce.codeVerifier, state: pkce.state });
      const redirectUri = `${window.location.origin}/auth-callback`;
      const signinUrl = await worker().buildSigninUrl(
        WEB_SIGNIN_BASE_URL,
        "web",
        redirectUri,
        pkce.codeChallenge,
        pkce.state,
      );
      window.location.assign(signinUrl);
    },

    async signOutAuth() {
      currentUser = null;
      cachedIdToken = null;
      cachedTokenExp = 0;
      refreshToken = null;
      authReadyPromise = Promise.resolve(null);
      await clearStoredAuth();
      emitFn("auth-changed", { user: null, error: null });
    },

    async resolveLocalDir() {
      throw new Error("Local workspaces are only available in Orch Desktop.");
    },

    async createLocalWorkspace() {
      throw new Error("Local workspaces are only available in Orch Desktop.");
    },

    async readLocalFileBytes() {
      throw new Error("Local file reads are only available in Orch Desktop.");
    },

    pickDirectory: async () => null,

    pickAttachmentFiles({ imagesOnly, imageExts, docExts, supportedExts }) {
      return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = true;
        const exts = imagesOnly ? imageExts : [...docExts, ...imageExts, ...supportedExts];
        if (exts.length > 0) input.accept = exts.map((e) => `.${e}`).join(",");
        const imageSet = new Set(imageExts);
        let settled = false;
        const done = (items: PlatformAttachmentInput[]) => {
          if (settled) return;
          settled = true;
          resolve(items);
        };
        input.onchange = () => {
          const files = Array.from(input.files ?? []);
          done(
            files.map((file) => {
              const dot = file.name.lastIndexOf(".");
              const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
              const isImage = imageSet.has(ext) || file.type.startsWith("image/");
              return {
                path: `web:${file.name}:${file.size}:${file.lastModified}`,
                name: file.name,
                isImage,
                file,
                previewUrl: isImage ? URL.createObjectURL(file) : undefined,
              };
            }),
          );
        };
        input.addEventListener("cancel", () => done([]));
        input.click();
      });
    },

    async onAttachmentDrop(handler) {
      const onDragOver = (e: DragEvent) => {
        if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
      };
      const onDrop = (e: DragEvent) => {
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length === 0) return;
        e.preventDefault();
        handler(
          files.map((file) => {
            const dot = file.name.lastIndexOf(".");
            const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
            const isImage = file.type.startsWith("image/") || DEFAULT_IMAGE_EXTS.has(ext);
            return {
              path: `web:${file.name}:${file.size}:${file.lastModified}`,
              name: getBasename(file.name),
              isImage,
              file,
              previewUrl: isImage ? URL.createObjectURL(file) : undefined,
            };
          }),
        );
      };
      window.addEventListener("dragover", onDragOver);
      window.addEventListener("drop", onDrop);
      return () => {
        window.removeEventListener("dragover", onDragOver);
        window.removeEventListener("drop", onDrop);
      };
    },

    localFileUrl: () => null,

    async startDictation(onEvent: (evt: DictationEvent) => void, bridge: DictationStreamBridge) {
      if (activeDictation) return;
      let ready = false;
      const capture = await startPcm16Capture((pcm16) => {
        if (ready) bridge.pushPcm(pcm16);
      });
      activeDictation = { capture, bridge };
      const forward = (evt: DictationEvent) => {
        if (evt.type === "stopped" || evt.type === "error") {
          const current = activeDictation;
          if (current?.bridge === bridge) {
            activeDictation = null;
            ready = false;
            void current.capture.stop().catch(() => {});
          }
        }
        onEvent(evt);
      };
      try {
        await bridge.start(forward);
        if (activeDictation?.bridge === bridge) {
          ready = true;
        }
      } catch (err) {
        if (activeDictation?.bridge === bridge) {
          activeDictation = null;
        }
        await capture.stop().catch(() => {});
        bridge.cancel();
        throw err;
      }
    },

    async stopDictation() {
      const current = activeDictation;
      if (!current) return;
      activeDictation = null;
      await current.capture.stop();
      current.bridge.stop();
    },

    async openConnectorOAuth(redirectUrl) {
      if (popupWatchTimer !== null) {
        window.clearInterval(popupWatchTimer);
        popupWatchTimer = null;
      }
      const startedAt = Date.now();
      const w = 620;
      const h = 740;
      const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
      const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
      const popup = window.open(
        redirectUrl,
        "orch-oauth",
        `popup=yes,width=${w},height=${h},left=${left},top=${top}`,
      );
      if (!popup) {
        window.location.assign(redirectUrl);
        return;
      }
      popupWatchTimer = window.setInterval(() => {
        if (popup.closed) {
          if (popupWatchTimer !== null) {
            window.clearInterval(popupWatchTimer);
            popupWatchTimer = null;
          }
          window.setTimeout(() => {
            if (lastOAuthDispatchedAt < startedAt) {
              dispatchOAuthOutcome({ kind: "connector", error: null });
            }
          }, 400);
        } else if (Date.now() - startedAt > 5 * 60_000 && popupWatchTimer !== null) {
          window.clearInterval(popupWatchTimer);
          popupWatchTimer = null;
        }
      }, 500);
    },

    async openExternal(url) {
      window.open(url, "_blank", "noopener,noreferrer");
    },

    createClient: () => worker(),

    async reportError(message, kind) {
      if (WEB_SENTRY_DSN) {
        Sentry.captureMessage(kind ? `[${kind}] ${message}` : message, "error");
      }
    },
  };
}

export const shell: PlatformShell = createWebShell();
