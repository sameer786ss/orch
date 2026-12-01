import * as Sentry from "@sentry/react";
import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onIdTokenChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";
import { getBasename } from "../utils";
import { getFirebaseWebConfig, WEB_API_BASE_URL, WEB_SENTRY_DSN } from "./env";
import type {
  DictationEvent,
  PlatformAttachmentInput,
  PlatformEventName,
  PlatformEvents,
  PlatformShell,
  UserDisplay,
} from "./types";

const OAUTH_CHANNEL = "orch-oauth";
const OAUTH_STORAGE_KEY = "orch:oauth:last";
const OAUTH_PENDING_SESSION_KEY = "orch:oauth:pending";
const OAUTH_MAX_AGE_MS = 30_000;

interface OAuthOutcomePayload {
  kind: "connector";
  error?: string | null;
  ts?: number;
  nonce?: string;
}

function userDisplayFromFirebase(user: User): UserDisplay {
  const displayName = user.displayName?.trim() || user.email?.split("@")[0]?.trim() || "there";
  return {
    id: user.uid,
    email: user.email ?? null,
    displayName,
    avatarUrl: user.photoURL?.trim() || null,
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
  let firebaseApp: FirebaseApp | null = null;
  let firebaseAuth: Auth | null = null;
  let currentUid: string | null = null;
  let authInitialized = false;
  let oauthListenersInitialized = false;
  let popupWatchTimer: number | null = null;
  let lastOAuthDispatchedAt = 0;
  let emitFn: <K extends PlatformEventName>(name: K, payload: PlatformEvents[K]) => void = () => {};
  const seenOAuthNonces = new Set<string>();
  const pendingOAuthOutcomes = new Map<"connector", OAuthOutcomePayload>();

  let activeDictation: {
    recorder: MediaRecorder;
    stream: MediaStream;
    chunks: Blob[];
    mimeType: string;
    onEvent: (evt: DictationEvent) => void;
    cancelled: boolean;
  } | null = null;

  function ensureAuth(): Auth {
    if (firebaseAuth) return firebaseAuth;
    const cfg = getFirebaseWebConfig();
    if (!cfg.apiKey || !cfg.projectId) {
      throw new Error(
        "Missing Firebase Web configuration (VITE_FIREBASE_API_KEY / VITE_FIREBASE_PROJECT_ID)."
      );
    }
    firebaseApp = getApps()[0] ?? initializeApp(cfg);
    firebaseAuth = getAuth(firebaseApp);
    return firebaseAuth;
  }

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
          : "Orch Web has been updated. You can close this window."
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

  function syncAuthState(user: User | null, emitEvent: boolean) {
    const nextUid = user?.uid ?? null;
    if (nextUid === currentUid) return;
    currentUid = nextUid;
    if (emitEvent) {
      emitFn("auth-changed", {
        user: user ? userDisplayFromFirebase(user) : null,
        error: null,
      });
    }
  }

  function ensureAuthSubscription() {
    if (authInitialized) return;
    authInitialized = true;
    onIdTokenChanged(ensureAuth(), (user) => syncAuthState(user, true));
  }

  return {
    isWeb: true,
    platformTag: "web",

    initApp(emit) {
      emitFn = emit;
      if (window.location.pathname.startsWith("/__/auth")) {
        renderPopupCloseFallback(
          "Firebase Auth Domain Misconfigured",
          "VITE_FIREBASE_AUTH_DOMAIN points to this app origin without a /__/auth proxy. Set VITE_FIREBASE_AUTH_DOMAIN to <project>.firebaseapp.com."
        );
        return false;
      }
      if (consumeOAuthReturn()) return false;
      if (WEB_SENTRY_DSN) {
        Sentry.init({ dsn: WEB_SENTRY_DSN, environment: import.meta.env.MODE });
      }
      initOAuthListeners();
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

    getLocalOrchd: async () => null,
    getGatewayBaseUrl: async () => WEB_API_BASE_URL,

    async getGatewayToken(forceRefresh = false) {
      const auth = ensureAuth();
      await auth.authStateReady();
      const user = auth.currentUser;
      if (!user) throw new Error("You are signed out. Sign in again to continue.");
      return user.getIdToken(forceRefresh);
    },

    getCurrentUserId: () => currentUid,

    async getAuthUser() {
      const auth = ensureAuth();
      let redirectError: string | null = null;
      try {
        await getRedirectResult(auth);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code && code !== "auth/no-auth-event") {
          redirectError = err instanceof Error ? err.message : String(err);
        }
      }
      await auth.authStateReady();
      const user = auth.currentUser;
      syncAuthState(user, false);
      ensureAuthSubscription();
      if (redirectError) {
        queueMicrotask(() => emitFn("auth-error", { error: redirectError! }));
      }
      return user ? userDisplayFromFirebase(user) : null;
    },

    async signInWithGoogle() {
      const auth = ensureAuth();
      ensureAuthSubscription();
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: "select_account" });
      try {
        const result = await signInWithPopup(auth, provider);
        if (result.user) syncAuthState(result.user, true);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === "auth/popup-blocked") {
          await signInWithRedirect(auth, provider);
          return;
        }
        if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
          throw new Error("Sign-in cancelled.");
        }
        throw err;
      }
    },

    async signOutAuth() {
      currentUid = null;
      await signOut(ensureAuth());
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
            })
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
            const isImage = file.type.startsWith("image/");
            return {
              path: `web:${file.name}:${file.size}:${file.lastModified}`,
              name: getBasename(file.name),
              isImage,
              file,
              previewUrl: isImage ? URL.createObjectURL(file) : undefined,
            };
          })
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

    async startDictation(onEvent, transcribeBlob) {
      if (activeDictation) return;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Voice dictation is not supported in this browser.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferred = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
      const mimeType = preferred.find((t) => MediaRecorder.isTypeSupported(t)) || "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const session = {
        recorder,
        stream,
        chunks: [] as Blob[],
        mimeType: recorder.mimeType || mimeType || "audio/webm",
        onEvent,
        cancelled: false,
      };
      activeDictation = session;
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) session.chunks.push(ev.data);
      };
      recorder.onerror = () => {
        for (const track of session.stream.getTracks()) track.stop();
        if (activeDictation === session) activeDictation = null;
        if (!session.cancelled) session.onEvent({ type: "error", message: "Microphone recording failed." });
      };
      recorder.onstop = async () => {
        for (const track of session.stream.getTracks()) track.stop();
        if (activeDictation === session) activeDictation = null;
        if (session.cancelled) return;
        const blob = new Blob(session.chunks, { type: session.mimeType });
        if (blob.size === 0) {
          session.onEvent({ type: "final", text: "" });
          return;
        }
        try {
          session.onEvent({ type: "final", text: await transcribeBlob(blob) });
        } catch (err) {
          session.onEvent({ type: "error", message: err instanceof Error ? err.message : String(err) });
        }
      };
      recorder.start();
    },

    async stopDictation() {
      if (activeDictation && activeDictation.recorder.state !== "inactive") {
        activeDictation.recorder.stop();
      }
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
        `popup=yes,width=${w},height=${h},left=${left},top=${top}`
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

    async reportError(message, kind) {
      if (WEB_SENTRY_DSN) {
        Sentry.captureMessage(kind ? `[${kind}] ${message}` : message, "error");
      }
    },
  };
}

export const shell: PlatformShell = createWebShell();
