import { fetchEventSource } from "@microsoft/fetch-event-source";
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
import type {
  AttachmentView,
  BlobRef,
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudProjectDto,
  ConnectorDto,
  DictationEvent,
  FileEntry,
  GithubAccountDto,
  GithubReposPageResponse,
  SessionPageResponse,
  SessionPatch,
  SessionRecordPage,
  SessionStreamEvent,
  UserDisplay,
  UserEvent,
} from "../generated";
import { getBasename, normalizePath } from "../utils";
import { getFirebaseWebConfig, WEB_API_BASE_URL, WEB_SENTRY_DSN } from "./env";
import { SessionEpoch, SessionLogState } from "./sessionReducer";
import type {
  PlatformAdapter,
  PlatformAttachmentInput,
  PlatformEventName,
  PlatformEvents,
} from "./types";

const STREAM_IDLE_MS = 65_000;
const USER_EVENTS_IDLE_MS = 75_000;
const MAX_FOLLOW_RECONNECTS = 6;
const OAUTH_CHANNEL = "orch-oauth";
const OAUTH_STORAGE_KEY = "orch:oauth:last";
const OAUTH_PENDING_SESSION_KEY = "orch:oauth:pending";
const OAUTH_MAX_AGE_MS = 30_000;

interface ConnectorCatalogEntryWire {
  id: string;
  name: string;
  description: string;
  category: string;
  iconUrl?: string | null;
  toolCount?: number;
}

interface ConnectorAccountWire {
  id: string;
  toolkit: string;
  status: string;
}

interface CloudFileListWire {
  files: Array<{ path: string; name: string }>;
  truncated: boolean;
}

interface RedirectUrlWire {
  redirectUrl: string;
}

interface TerminalTicketWire {
  ticket: string;
}

class ApiHttpError extends Error {
  status: number;
  code: string | null;

  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = code;
  }
}

class FatalStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalStreamError";
  }
}

class TypedEventBus {
  private listeners = new Map<PlatformEventName, Set<(payload: never) => void>>();

  on<K extends PlatformEventName>(
    name: K,
    handler: (payload: PlatformEvents[K]) => void
  ): () => void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    const fn = handler as (payload: never) => void;
    set.add(fn);
    return () => {
      set?.delete(fn);
    };
  }

  emit<K extends PlatformEventName>(name: K, payload: PlatformEvents[K]): void {
    const set = this.listeners.get(name);
    if (!set) return;
    for (const fn of set) {
      (fn as (p: PlatformEvents[K]) => void)(payload);
    }
  }
}

function userDisplayFromFirebase(user: User): UserDisplay {
  const displayName =
    user.displayName?.trim() ||
    user.email?.split("@")[0]?.trim() ||
    "there";
  const avatarUrl = user.photoURL?.trim() || null;
  const initial = displayName.charAt(0).toUpperCase() || "?";
  return {
    id: user.uid,
    email: user.email ?? null,
    displayName,
    avatarUrl,
    initial,
  };
}

function absoluteCloudPath(repoDir: string, rawPath: string): string {
  const cleanRoot = normalizePath(repoDir).replace(/\/+$/, "");
  const trimmed = rawPath.trim().replace(/^file:\/\//, "");
  const norm = normalizePath(trimmed);
  if (norm === cleanRoot || norm.startsWith(`${cleanRoot}/`)) {
    return norm;
  }
  const rel = norm.replace(/^\/+/, "");
  return rel ? `${cleanRoot}/${rel}` : cleanRoot;
}

function relativeCloudPath(repoDir: string, absPath: string): string {
  const prefix = `${repoDir.replace(/\/+$/, "")}/`;
  return absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath;
}

function buildWsBaseUrl(): string {
  if (WEB_API_BASE_URL.startsWith("https://")) {
    return `wss://${WEB_API_BASE_URL.slice("https://".length)}`;
  }
  if (WEB_API_BASE_URL.startsWith("http://")) {
    return `ws://${WEB_API_BASE_URL.slice("http://".length)}`;
  }
  return WEB_API_BASE_URL;
}

function createWebPlatform(): PlatformAdapter {
  const bus = new TypedEventBus();
  const epoch = new SessionEpoch();
  const sessionState = new SessionLogState();

  let firebaseApp: FirebaseApp | null = null;
  let firebaseAuth: Auth | null = null;
  let currentUid: string | null = null;
  let activeProject: CloudProjectDto | null = null;
  let activeChatAbort: AbortController | null = null;
  let userEventsAbort: AbortController | null = null;
  let authInitialized = false;
  let oauthListenersInitialized = false;
  let popupWatchTimer: number | null = null;
  let lastOAuthDispatchedAt = 0;
  const seenOAuthNonces = new Set<string>();
  const pendingOAuthOutcomes = new Map<"github" | "connector", {
    kind: "github" | "connector";
    error?: string | null;
    login?: string | null;
  }>();

  const mediaUrlCache = new Map<string, string>();
  const mediaInFlight = new Map<string, Promise<string | null>>();

  const terminals = new Map<
    string,
    {
      ws: WebSocket | null;
      closed: boolean;
      pendingInput: string[];
      pendingResize: { cols: number; rows: number } | null;
    }
  >();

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

  async function requireToken(forceRefresh = false): Promise<string> {
    const auth = ensureAuth();
    await auth.authStateReady();
    const user = auth.currentUser;
    if (!user) throw new Error("You are signed out. Sign in again to continue.");
    return user.getIdToken(forceRefresh);
  }

  async function parseApiError(resp: Response): Promise<ApiHttpError> {
    const status = resp.status;
    const text = await resp.text().catch(() => "");
    try {
      const parsed = JSON.parse(text) as { error?: string; message?: string; code?: string };
      const msg = parsed.error?.trim() || parsed.message?.trim() || `HTTP ${status}`;
      return new ApiHttpError(status, parsed.code ?? null, msg);
    } catch {
      return new ApiHttpError(status, null, text.trim() || `HTTP ${status}`);
    }
  }

  async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const exec = async (forceRefresh: boolean) => {
      const token = await requireToken(forceRefresh);
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return fetch(`${WEB_API_BASE_URL}${path}`, { ...init, headers });
    };

    let resp = await exec(false);
    if (resp.status === 401) {
      resp = await exec(true);
    }
    if (!resp.ok) {
      throw await parseApiError(resp);
    }
    return resp;
  }

  async function getJson<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(`${WEB_API_BASE_URL}${path}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
      }
    }
    const resp = await apiFetch(url.pathname + url.search);
    return (await resp.json()) as T;
  }

  async function postJson<T>(path: string, body?: unknown): Promise<T> {
    const resp = await apiFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return (await resp.json()) as T;
  }

  async function deleteOk(path: string): Promise<void> {
    await apiFetch(path, { method: "DELETE" });
  }

  function clearMediaCacheInternal() {
    for (const url of mediaUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    mediaUrlCache.clear();
    mediaInFlight.clear();
  }

  async function fetchObjectUrl(cacheKey: string, apiPath: string): Promise<string | null> {
    const cached = mediaUrlCache.get(cacheKey);
    if (cached) return cached;
    const inflight = mediaInFlight.get(cacheKey);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const resp = await apiFetch(apiPath);
        const blob = await resp.blob();
        const objectUrl = URL.createObjectURL(blob);
        mediaUrlCache.set(cacheKey, objectUrl);
        return objectUrl;
      } catch {
        return null;
      } finally {
        mediaInFlight.delete(cacheKey);
      }
    })();
    mediaInFlight.set(cacheKey, promise);
    return promise;
  }

  function applyStreamEvent(ev: SessionStreamEvent, runEpoch: number, onPatch: (patch: SessionPatch) => void): boolean {
    if (!epoch.isCurrent(runEpoch)) return false;
    if (ev.type === "delta" && ev.event.type === "fileWritten") {
      bus.emit("file-written", { path: ev.event.path });
    }
    const outcome = sessionState.applyStreamEvent(ev);
    for (const patch of outcome.patches) {
      onPatch(patch);
    }
    return outcome.needsResync;
  }

  async function drainSseStream(
    path: string,
    init: { method: "GET" | "POST"; body?: string; signal: AbortSignal },
    cursorRef: { seq: number },
    onStreamEvent: (ev: SessionStreamEvent) => boolean
  ): Promise<boolean> {
    const token = await requireToken();
    let completed = false;
    let needsResync = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const localAbort = new AbortController();

    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        localAbort.abort(new Error("stream timed out"));
      }, STREAM_IDLE_MS);
    };
    const onParentAbort = () => localAbort.abort(init.signal.reason);
    init.signal.addEventListener("abort", onParentAbort, { once: true });

    try {
      resetIdle();
      await fetchEventSource(`${WEB_API_BASE_URL}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "text/event-stream",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body,
        signal: localAbort.signal,
        openWhenHidden: true,
        async onopen(resp) {
          resetIdle();
          if (!resp.ok) {
            const apiErr = await parseApiError(resp);
            throw new FatalStreamError(apiErr.message);
          }
        },
        onmessage(msg) {
          resetIdle();
          const trimmed = msg.data.trim();
          if (!trimmed) return;
          let parsed: SessionStreamEvent;
          try {
            parsed = JSON.parse(trimmed) as SessionStreamEvent;
          } catch {
            return;
          }
          if (parsed.type === "heartbeat") return;
          if (parsed.type === "entry") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.record.seq);
          } else if (parsed.type === "liveSnapshot") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.snapshot.baseSeq);
          } else if (parsed.type === "delta") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.baseSeq);
          } else if (parsed.type === "turnCommitted") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.lastSeq);
          } else if (parsed.type === "done") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.lastSeq);
            completed = true;
            onStreamEvent(parsed);
            localAbort.abort();
            return;
          }
          needsResync = onStreamEvent(parsed);
          if (needsResync) {
            localAbort.abort();
          }
        },
        onerror(err) {
          throw err;
        },
      });
    } catch (err) {
      if (init.signal.aborted) return true;
      if (completed || needsResync) return completed;
      if (err instanceof FatalStreamError) throw err;
      throw err;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      init.signal.removeEventListener("abort", onParentAbort);
    }
    return completed;
  }

  async function followSessionStream(
    sessionId: string,
    afterSeq: number,
    signal: AbortSignal,
    runEpoch: number,
    onPatch: (patch: SessionPatch) => void
  ): Promise<void> {
    const cursorRef = { seq: Math.max(0, afterSeq) };
    let attempt = 0;

    while (!signal.aborted && epoch.isCurrent(runEpoch)) {
      try {
        const done = await drainSseStream(
          `/cloud/sessions/${encodeURIComponent(sessionId)}/stream?afterSeq=${cursorRef.seq}`,
          { method: "GET", signal },
          cursorRef,
          (ev) => applyStreamEvent(ev, runEpoch, onPatch)
        );
        attempt = 0;
        if (done) return;
      } catch (err) {
        if (signal.aborted || !epoch.isCurrent(runEpoch)) return;
        if (err instanceof FatalStreamError) throw err;
        attempt += 1;
        if (attempt > MAX_FOLLOW_RECONNECTS) throw err;
      }
      const backoffMs = Math.min(8000, 500 << Math.min(4, attempt));
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, backoffMs);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true }
        );
      });
    }
  }

  function stopUserEventsLoop() {
    userEventsAbort?.abort();
    userEventsAbort = null;
  }

  function startUserEventsLoop() {
    stopUserEventsLoop();
    const controller = new AbortController();
    userEventsAbort = controller;

    void (async () => {
      let backoffMs = 1000;
      let lastSeq = 0;
      let connectedOnce = false;

      while (!controller.signal.aborted) {
        let token: string;
        try {
          token = await requireToken();
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }

        const localAbort = new AbortController();
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        const resetIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => localAbort.abort(), USER_EVENTS_IDLE_MS);
        };
        const onOuterAbort = () => localAbort.abort();
        controller.signal.addEventListener("abort", onOuterAbort, { once: true });

        try {
          resetIdle();
          await fetchEventSource(`${WEB_API_BASE_URL}/cloud/events`, {
            method: "GET",
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "text/event-stream",
            },
            signal: localAbort.signal,
            openWhenHidden: true,
            async onopen(resp) {
              resetIdle();
              if (!resp.ok) {
                throw new Error(`HTTP ${resp.status}`);
              }
              backoffMs = 1000;
              if (connectedOnce) {
                bus.emit("cloud-event", {
                  type: "resyncRequired",
                  seq: lastSeq,
                  reason: "reconnected",
                });
              }
              connectedOnce = true;
            },
            onmessage(msg) {
              resetIdle();
              const trimmed = msg.data.trim();
              if (!trimmed) return;
              try {
                const ev = JSON.parse(trimmed) as UserEvent;
                if (ev.type === "heartbeat") return;
                if ("seq" in ev && typeof ev.seq === "number") {
                  if (lastSeq > 0 && ev.seq > lastSeq + 1) {
                    bus.emit("cloud-event", {
                      type: "resyncRequired",
                      seq: ev.seq,
                      reason: "sequence_gap",
                    });
                  }
                  lastSeq = Math.max(lastSeq, ev.seq);
                }
                bus.emit("cloud-event", ev);
              } catch {
                // Ignore malformed event frames
              }
            },
            onerror(err) {
              throw err;
            },
          });
        } catch {
          // Reconnect with exponential backoff
        } finally {
          if (idleTimer) clearTimeout(idleTimer);
          controller.signal.removeEventListener("abort", onOuterAbort);
        }

        if (controller.signal.aborted) break;
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(30_000, backoffMs * 2);
      }
    })();
  }

  interface OAuthOutcomePayload {
    kind: "github" | "connector";
    error?: string | null;
    login?: string | null;
    ts?: number;
    nonce?: string;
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
    if (payload.kind === "github") {
      bus.emit("github-changed", { error: payload.error ?? null, login: payload.login ?? null });
    } else {
      bus.emit("connector-changed", { error: payload.error ?? null });
    }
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

  function consumeOAuthReturnFromStorageOrUrl(): boolean {
    try {
      const pendingRaw = sessionStorage.getItem(OAUTH_PENDING_SESSION_KEY);
      if (pendingRaw) {
        sessionStorage.removeItem(OAUTH_PENDING_SESSION_KEY);
        const parsed = JSON.parse(pendingRaw) as OAuthOutcomePayload;
        if (parsed.kind === "github" || parsed.kind === "connector") {
          dispatchOAuthOutcome(parsed, true);
        }
      }
    } catch {
      // Ignore storage errors
    }

    const params = new URLSearchParams(window.location.search);
    const kind = params.get("oauth");
    if (kind !== "github" && kind !== "connector") return false;

    const status = params.get("status");
    const login = params.get("login");
    const msg = params.get("message");
    const error =
      status === "success"
        ? null
        : msg || (kind === "github" ? "GitHub connection was not completed." : "The connector sign-in was not completed.");

    const payload: OAuthOutcomePayload = {
      kind,
      error,
      login,
      ts: Date.now(),
      nonce: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    };
    window.history.replaceState(null, "", window.location.pathname);

    try {
      const bc = new BroadcastChannel(OAUTH_CHANNEL);
      bc.postMessage(payload);
      bc.close();
    } catch {
      // Ignore BroadcastChannel unavailability
    }
    try {
      localStorage.setItem(OAUTH_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }

    if (window.name === "orch-oauth" || window.opener) {
      renderPopupCloseFallback(
        error ? "Authorization not completed" : kind === "github" ? "GitHub connected" : "Integration connected",
        error ? `${error} You can close this window.` : "Orch Web has been updated. You can close this window."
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
        if (event.data && (event.data.kind === "github" || event.data.kind === "connector")) {
          dispatchOAuthOutcome(event.data as OAuthOutcomePayload);
        }
      };
    }
    window.addEventListener("storage", (event) => {
      if (event.key !== OAUTH_STORAGE_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as OAuthOutcomePayload;
        if (parsed.kind === "github" || parsed.kind === "connector") {
          dispatchOAuthOutcome(parsed);
        }
      } catch {
        // Ignore malformed storage payload
      }
    });
  }

  function syncAuthState(user: User | null, emitEvent: boolean) {
    const nextUid = user?.uid ?? null;
    if (nextUid === currentUid) return;
    currentUid = nextUid;
    if (user) {
      startUserEventsLoop();
      if (emitEvent) {
        bus.emit("auth-changed", { user: userDisplayFromFirebase(user), error: null });
      }
    } else {
      stopUserEventsLoop();
      activeChatAbort?.abort();
      activeProject = null;
      sessionState.reset();
      clearMediaCacheInternal();
      if (emitEvent) {
        bus.emit("auth-changed", { user: null, error: null });
      }
    }
  }

  function ensureAuthSubscription() {
    if (authInitialized) return;
    authInitialized = true;
    const auth = ensureAuth();
    onIdTokenChanged(auth, (user) => {
      syncAuthState(user, true);
    });
  }

  function prefStorageKey(key: string, scoped = false): string {
    const uid = currentUid || "anon";
    return scoped ? `orch:pref:${uid}:${key}` : `orch:pref:${key}`;
  }

  function requireActiveProject(): CloudProjectDto {
    if (!activeProject) {
      throw new Error("Open a cloud repository before continuing.");
    }
    return activeProject;
  }

  function openPopupOrTab(url: string, kind: "github" | "connector") {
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
      url,
      "orch-oauth",
      `popup=yes,width=${w},height=${h},left=${left},top=${top}`
    );
    if (!popup) {
      window.location.assign(url);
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
            dispatchOAuthOutcome({ kind, error: null });
          }
        }, 400);
      } else if (Date.now() - startedAt > 5 * 60_000) {
        if (popupWatchTimer !== null) {
          window.clearInterval(popupWatchTimer);
          popupWatchTimer = null;
        }
      }
    }, 500);
  }

  return {
    isWeb: true,

    initApp() {
      if (window.location.pathname.startsWith("/__/auth")) {
        renderPopupCloseFallback(
          "Firebase Auth Domain Misconfigured",
          "VITE_FIREBASE_AUTH_DOMAIN points to this app origin without a /__/auth proxy. Set VITE_FIREBASE_AUTH_DOMAIN to <project>.firebaseapp.com."
        );
        return false;
      }
      if (consumeOAuthReturnFromStorageOrUrl()) {
        return false;
      }
      if (WEB_SENTRY_DSN) {
        Sentry.init({
          dsn: WEB_SENTRY_DSN,
          environment: import.meta.env.MODE,
        });
      }
      initOAuthListeners();
      return true;
    },

    async showMainWindow() {},
    getWindowControls: () => null,

    async onEvent<K extends PlatformEventName>(
      name: K,
      handler: (payload: PlatformEvents[K]) => void
    ) {
      const unlisten = bus.on(name, handler);
      if (name === "github-changed" || name === "connector-changed") {
        const pendingKey = name === "github-changed" ? "github" : "connector";
        const pending = pendingOAuthOutcomes.get(pendingKey);
        if (pending) {
          pendingOAuthOutcomes.delete(pendingKey);
          queueMicrotask(() => dispatchOAuthOutcome(pending));
        }
      }
      return unlisten;
    },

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
        queueMicrotask(() => bus.emit("auth-error", { error: redirectError! }));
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
        if (result.user) {
          syncAuthState(result.user, true);
        }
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
      const auth = ensureAuth();
      stopUserEventsLoop();
      activeChatAbort?.abort();
      activeProject = null;
      currentUid = null;
      sessionState.reset();
      clearMediaCacheInternal();
      await signOut(auth);
    },

    getBootstrap: () => getJson<BootstrapResponse>("/bootstrap"),
    getBudget: () => getJson<BudgetDto>("/budget"),

    async setWorkspace() {
      throw new Error("Local workspaces are only available in Orch Desktop.");
    },
    async createLocalWorkspace() {
      throw new Error("Local workspaces are only available in Orch Desktop.");
    },
    async activateCloudProject(project) {
      if (activeProject && activeProject.id !== project.id) {
        activeChatAbort?.abort();
        sessionState.reset();
        clearMediaCacheInternal();
      }
      activeProject = project;
    },
    listCloudProjects: () => getJson<CloudProjectDto[]>("/cloud/projects"),
    openCloudProject: (repoUrl) => postJson<CloudProjectDto>("/cloud/projects", { repoUrl }),
    createCloudProject: (name, description, isPrivate) =>
      postJson<CloudProjectDto>("/cloud/projects/create", {
        name,
        description,
        private: isPrivate,
      }),
    deleteCloudProject: (projectId) => deleteOk(`/cloud/projects/${encodeURIComponent(projectId)}`),
    async deleteLocalWorkspace() {},
    pickDirectory: async () => null,

    listSessionsForWorkspace: (workspacePath, limit, cursor) =>
      getJson<SessionPageResponse>("/cloud/sessions", {
        workspace: workspacePath,
        limit,
        cursor: cursor ?? undefined,
      }),

    async resetSession() {
      activeChatAbort?.abort();
      epoch.next();
      return sessionState.reset();
    },

    async loadSession(sessionId, limit) {
      activeChatAbort?.abort();
      const runEpoch = epoch.next();
      const cappedLimit = Math.max(1, Math.min(200, limit || 50));
      const page = await getJson<SessionRecordPage>(
        `/cloud/sessions/${encodeURIComponent(sessionId)}/history`,
        { limit: cappedLimit }
      );
      if (epoch.isCurrent(runEpoch)) {
        return sessionState.loadPage(sessionId, page.records, page.hasMore, page.earliestSeq);
      }
      return sessionState.resetPatch();
    },

    async loadEarlierSession(sessionId, limit) {
      const runEpoch = epoch.current();
      const before = sessionState.earliestSeq;
      if (before === null) {
        return { type: "historyPrepended", messages: [], hasMore: false, earliestSeq: null };
      }
      const cappedLimit = Math.max(1, Math.min(200, limit || 50));
      const page = await getJson<SessionRecordPage>(
        `/cloud/sessions/${encodeURIComponent(sessionId)}/history`,
        { limit: cappedLimit, before }
      );
      if (epoch.isCurrent(runEpoch)) {
        return sessionState.prependPage(page.records, page.hasMore, page.earliestSeq);
      }
      return {
        type: "historyPrepended",
        messages: [],
        hasMore: sessionState.hasMore,
        earliestSeq: sessionState.earliestSeq,
      };
    },

    clearSession: (sessionId) => deleteOk(`/cloud/sessions/${encodeURIComponent(sessionId)}`),

    async getUserPref(key, scoped = false) {
      try {
        return localStorage.getItem(prefStorageKey(key, scoped));
      } catch {
        return null;
      }
    },

    async setUserPref(key, value, scoped = false) {
      try {
        localStorage.setItem(prefStorageKey(key, scoped), value);
      } catch {
        // Ignore storage errors
      }
    },

    async startChat(sessionId, model, prompt, attachments, thinkingEffort, onEvent) {
      const project = requireActiveProject();
      const runId = crypto.randomUUID();
      const runEpoch = epoch.current();
      activeChatAbort?.abort();
      const controller = new AbortController();
      activeChatAbort = controller;

      const uploadedBlobs: BlobRef[] = [];
      for (const att of attachments) {
        if (!att.file) continue;
        const mime = att.file.type || "application/octet-stream";
        const resp = await apiFetch(
          `/cloud/blobs?name=${encodeURIComponent(att.name)}`,
          {
            method: "POST",
            headers: { "Content-Type": mime },
            body: att.file,
            signal: controller.signal,
          }
        );
        const blob = (await resp.json()) as BlobRef;
        if (att.previewUrl && att.isImage) {
          mediaUrlCache.set(`blob:${blob.blobId}`, att.previewUrl);
        }
        uploadedBlobs.push(blob);
      }

      const optimisticViews: AttachmentView[] = uploadedBlobs.map((b) => ({
        name: b.name,
        path: null,
        blobId: b.blobId,
        mimeType: b.mimeType,
        sizeBytes: b.sizeBytes,
        width: b.width ?? null,
        height: b.height ?? null,
        lineRange: null,
        isImage: b.mimeType.startsWith("image/"),
      }));

      const afterSeq = sessionState.lastSeq;
      for (const patch of sessionState.beginOptimisticTurn(runId, prompt, optimisticViews)) {
        onEvent(patch);
      }
      bus.emit("sessions-updated", undefined);

      const cursorRef = { seq: Math.max(0, afterSeq) };
      const body = JSON.stringify({
        sessionId,
        prompt,
        model,
        workspace: project.workspace,
        attachments: uploadedBlobs,
        thinkingEffort,
        idempotencyKey: runId,
        platform: "web",
      });

      try {
        const done = await drainSseStream(
          "/cloud/chat/stream",
          { method: "POST", body, signal: controller.signal },
          cursorRef,
          (ev) => applyStreamEvent(ev, runEpoch, onEvent)
        );
        if (!done && !controller.signal.aborted && epoch.isCurrent(runEpoch)) {
          await followSessionStream(sessionId, cursorRef.seq, controller.signal, runEpoch, onEvent);
        }
      } catch (err) {
        if (!controller.signal.aborted && epoch.isCurrent(runEpoch)) {
          const msg = err instanceof Error ? err.message : String(err);
          onEvent(sessionState.setTailError(msg));
          const doneOutcome = sessionState.applyStreamEvent({
            type: "done",
            lastSeq: sessionState.lastSeq,
            running: false,
          });
          for (const p of doneOutcome.patches) onEvent(p);
          throw err;
        }
      } finally {
        if (activeChatAbort === controller) {
          activeChatAbort = null;
        }
        bus.emit("sessions-updated", undefined);
      }
    },

    async streamCloudSession(sessionId, onEvent) {
      const runEpoch = epoch.current();
      activeChatAbort?.abort();
      const controller = new AbortController();
      activeChatAbort = controller;
      const afterSeq = sessionState.lastSeq;

      try {
        await followSessionStream(sessionId, afterSeq, controller.signal, runEpoch, onEvent);
      } catch (err) {
        if (!controller.signal.aborted && epoch.isCurrent(runEpoch)) {
          const msg = err instanceof Error ? err.message : String(err);
          onEvent(sessionState.setTailError(msg));
          const doneOutcome = sessionState.applyStreamEvent({
            type: "done",
            lastSeq: sessionState.lastSeq,
            running: false,
          });
          for (const p of doneOutcome.patches) onEvent(p);
        }
      } finally {
        if (activeChatAbort === controller) {
          activeChatAbort = null;
        }
        bus.emit("sessions-updated", undefined);
      }
    },

    async cancelChat(sessionId) {
      activeChatAbort?.abort();
      await postJson("/cloud/chat/cancel", { sessionId });
    },

    async listWorkspaceFiles(query, limit) {
      const project = requireActiveProject();
      const resp = await getJson<CloudFileListWire>("/cloud/files/list", {
        workspace: project.workspace,
        query: query.trim() || undefined,
        limit,
      });
      return resp.files as FileEntry[];
    },

    async listWorkspaceDir(path) {
      const project = requireActiveProject();
      return getJson<CloudDirListing>("/cloud/files/tree", {
        workspace: project.workspace,
        path,
      });
    },

    async readTextFile(path) {
      const project = requireActiveProject();
      const abs = absoluteCloudPath(project.repoDir, path);
      const res = await getJson<CloudFileContent>("/cloud/files/text", {
        workspace: project.workspace,
        path: abs,
      });
      return {
        ...res,
        path: relativeCloudPath(project.repoDir, res.path),
      };
    },

    async readBinaryFile(path) {
      const project = requireActiveProject();
      const abs = absoluteCloudPath(project.repoDir, path);
      const url = new URL(`${WEB_API_BASE_URL}/cloud/files/binary`);
      url.searchParams.set("workspace", project.workspace);
      url.searchParams.set("path", abs);
      const resp = await apiFetch(url.pathname + url.search);
      return resp.arrayBuffer();
    },

    localFileUrl: () => null,
    syncBlobImageUrl: (blobId) => mediaUrlCache.get(`blob:${blobId}`) ?? null,
    resolveBlobImageUrl: (blobId) =>
      fetchObjectUrl(`blob:${blobId}`, `/cloud/blobs/${encodeURIComponent(blobId)}`),
    syncWorkspaceImageUrl(path, version, epochNum) {
      if (!activeProject) return null;
      const key = `file:${activeProject.workspace}:${path}:${epochNum}-${version}`;
      return mediaUrlCache.get(key) ?? null;
    },
    async resolveWorkspaceImageUrl(path, version, epochNum) {
      const project = activeProject;
      if (!project) return null;
      const abs = absoluteCloudPath(project.repoDir, path);
      const url = new URL(`${WEB_API_BASE_URL}/cloud/files/binary`);
      url.searchParams.set("workspace", project.workspace);
      url.searchParams.set("path", abs);
      const key = `file:${project.workspace}:${path}:${epochNum}-${version}`;
      return fetchObjectUrl(key, url.pathname + url.search);
    },
    clearMediaCache: clearMediaCacheInternal,

    pickAttachmentFiles({ imagesOnly, imageExts, docExts, supportedExts }) {
      return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = true;
        const exts = imagesOnly ? imageExts : [...docExts, ...imageExts, ...supportedExts];
        if (exts.length > 0) {
          input.accept = exts.map((e) => `.${e}`).join(",");
        }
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
        if (e.dataTransfer?.types.includes("Files")) {
          e.preventDefault();
        }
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

    async startDictation(onEvent) {
      if (activeDictation) return;
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
        throw new Error("Voice dictation is not supported in this browser.");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/mp4",
      ];
      const mimeType =
        preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      const chunks: Blob[] = [];
      const session = {
        recorder,
        stream,
        chunks,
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
        if (!session.cancelled) {
          session.onEvent({ type: "error", message: "Microphone recording failed." });
        }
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
          const resp = await apiFetch("/cloud/transcribe", {
            method: "POST",
            headers: { "Content-Type": blob.type || "audio/webm" },
            body: blob,
          });
          const data = (await resp.json()) as { text: string };
          session.onEvent({ type: "final", text: data.text ?? "" });
        } catch (err) {
          session.onEvent({
            type: "error",
            message: err instanceof Error ? err.message : String(err),
          });
        }
      };
      recorder.start();
    },

    async stopDictation() {
      const current = activeDictation;
      if (!current) return;
      if (current.recorder.state !== "inactive") {
        current.recorder.stop();
      }
    },

    async terminalOpen(id, cols, rows, onEvent) {
      const project = requireActiveProject();
      const prev = terminals.get(id);
      if (prev) {
        prev.closed = true;
        prev.ws?.close();
      }
      const entry = {
        ws: null as WebSocket | null,
        closed: false,
        pendingInput: [] as string[],
        pendingResize: null as { cols: number; rows: number } | null,
      };
      terminals.set(id, entry);

      const { ticket } = await postJson<TerminalTicketWire>("/cloud/terminal/ticket");
      if (entry.closed) return;

      const url = new URL(`${buildWsBaseUrl()}/cloud/terminal`);
      url.searchParams.set("workspace", project.workspace);
      url.searchParams.set("cols", String(Math.max(1, cols)));
      url.searchParams.set("rows", String(Math.max(1, rows)));
      url.searchParams.set("ticket", ticket);

      const encoder = new TextEncoder();
      const decoder = new TextDecoder();

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(url.toString());
        ws.binaryType = "arraybuffer";
        entry.ws = ws;
        let opened = false;

        ws.onopen = () => {
          opened = true;
          if (entry.closed) {
            ws.close();
            resolve();
            return;
          }
          if (entry.pendingResize) {
            ws.send(JSON.stringify({ type: "resize", ...entry.pendingResize }));
            entry.pendingResize = null;
          }
          for (const chunk of entry.pendingInput.splice(0)) {
            ws.send(encoder.encode(chunk));
          }
          resolve();
        };

        ws.onmessage = (msg) => {
          if (entry.closed) return;
          if (msg.data instanceof ArrayBuffer) {
            const text = decoder.decode(msg.data, { stream: true });
            if (text) onEvent({ type: "data", data: text });
          } else if (typeof msg.data === "string") {
            try {
              const ctrl = JSON.parse(msg.data) as { type?: string };
              if (ctrl.type === "exit") {
                onEvent({ type: "exit" });
              }
            } catch {
              // Ignore non-JSON control text
            }
          }
        };

        ws.onerror = () => {
          if (!opened) reject(new Error("Could not connect to cloud terminal."));
        };

        ws.onclose = () => {
          const tail = decoder.decode();
          if (tail && !entry.closed) onEvent({ type: "data", data: tail });
          if (!entry.closed) onEvent({ type: "exit" });
          if (terminals.get(id) === entry) terminals.delete(id);
          if (!opened) reject(new Error("Cloud terminal connection closed."));
        };
      });
    },

    async terminalWrite(id, data) {
      const entry = terminals.get(id);
      if (!entry || entry.closed) throw new Error(`no terminal session: ${id}`);
      if (!entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
        entry.pendingInput.push(data);
        return;
      }
      entry.ws.send(new TextEncoder().encode(data));
    },

    async terminalResize(id, cols, rows) {
      const entry = terminals.get(id);
      if (!entry || entry.closed) return;
      if (!entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
        entry.pendingResize = { cols, rows };
        return;
      }
      entry.ws.send(JSON.stringify({ type: "resize", cols, rows }));
    },

    async terminalClose(id) {
      const entry = terminals.get(id);
      if (!entry) return;
      entry.closed = true;
      terminals.delete(id);
      if (entry.ws) {
        if (entry.ws.readyState === WebSocket.OPEN) {
          entry.ws.send(JSON.stringify({ type: "close" }));
        }
        entry.ws.close();
      }
    },

    async listConnectors(): Promise<ConnectorDto[]> {
      const [catalog, accountsResp] = await Promise.all([
        getJson<ConnectorCatalogEntryWire[]>("/composio/catalog"),
        getJson<{ accounts: ConnectorAccountWire[] }>("/composio/accounts"),
      ]);
      const connectedSet = new Set(
        accountsResp.accounts
          .filter((a) => a.status === "ACTIVE")
          .map((a) => a.toolkit.toLowerCase())
      );
      return catalog.map((entry) => ({
        id: entry.id,
        name: entry.name,
        description: entry.description,
        category: entry.category,
        iconUrl: entry.iconUrl ?? null,
        connected: connectedSet.has(entry.id.toLowerCase()),
        toolCount: entry.toolCount ?? 0,
      }));
    },

    getGithubAccount: () => getJson<GithubAccountDto | null>("/github/account"),

    async connectGithub() {
      const { redirectUrl } = await postJson<RedirectUrlWire>("/github/connect", {
        platform: "web",
      });
      openPopupOrTab(redirectUrl, "github");
    },

    disconnectGithubAccount: () => deleteOk("/github/account"),

    listGithubRepos: (query, cursor) =>
      getJson<GithubReposPageResponse>("/github/repos", {
        query: query.trim() || undefined,
        cursor: cursor ?? undefined,
      }),

    async connectConnector(connectorId) {
      const { redirectUrl } = await postJson<RedirectUrlWire>("/composio/connect", {
        toolkit: connectorId,
        platform: "web",
      });
      openPopupOrTab(redirectUrl, "connector");
    },

    async disconnectConnector(connectorId) {
      const { accounts } = await getJson<{ accounts: ConnectorAccountWire[] }>("/composio/accounts");
      const match = accounts.find(
        (a) => a.status === "ACTIVE" && a.toolkit.toLowerCase() === connectorId.toLowerCase()
      );
      if (!match) {
        throw new Error(`${connectorId} is not connected.`);
      }
      await deleteOk(`/composio/accounts/${encodeURIComponent(match.id)}`);
    },

    async openExternal(url) {
      window.open(url, "_blank", "noopener,noreferrer");
    },

    createEmbeddedWebview: () => null,

    async reportError(message, kind) {
      if (WEB_SENTRY_DSN) {
        Sentry.captureMessage(kind ? `[${kind}] ${message}` : message, "error");
      }
    },
  };
}

export const webPlatform: PlatformAdapter = createWebPlatform();
export const platform: PlatformAdapter = webPlatform;

