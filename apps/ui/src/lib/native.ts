import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Menu, PredefinedMenuItem } from "@tauri-apps/api/menu";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import type { AuthUserDto, DictationEvent } from "@orch/api-client";
import {
  clearStoredAuth,
  consumePendingPkce,
  loadStoredAuth,
  savePendingPkce,
  saveStoredAuth,
} from "./authStore";
import { commands } from "./bindings";
import { GCP_FUNCTIONS_URL, IS_WEB, WEB_SIGNIN_BASE_URL } from "./env";
import { startPcm16Capture, type PcmCaptureHandle } from "./pcmAudioWorklet";
import { cloudApi, publicCloudApi, registerWebTokenGetter, type OrchTarget } from "./transport";
import { getBasename, IS_MAC } from "./utils";

export type DocumentArtifactKind = "pdf" | "docx" | "xlsx" | "pptx";

export interface UserDisplay {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  initial: string;
}

export interface PlatformAttachmentInput {
  path: string;
  name: string;
  isImage: boolean;
  file?: File;
  previewUrl?: string;
}

export type TerminalEvent =
  | { type: "data"; data: string }
  | { type: "error"; message: string }
  | { type: "exit" };

export interface UpdaterStatusSnapshot {
  status:
    | "idle"
    | "checking"
    | "none"
    | "downloading"
    | "readyToRestart"
    | "manualUpdate"
    | "installing"
    | "failed";
  version: string;
  percent: number;
  error: string | null;
}

export interface WindowControls {
  isMaximized(): Promise<boolean>;
  onResized(cb: () => void): Promise<() => void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "heic", "heif"]);
const EDITABLE = "input, textarea, [contenteditable]";
const SELECTABLE = `${EDITABLE}, .selectable`;

export function formatRelativeTime(ts?: number): string {
  if (!ts) return "now";
  const sec = Math.abs(Math.round((Date.now() - ts) / 1000));
  if (sec < 45) return "now";
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))}m`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h`;
  if (sec < 604800) return `${Math.round(sec / 86400)}d`;
  if (sec < 2592000) return `${Math.round(sec / 604800)}w`;
  if (sec < 31536000) return `${Math.round(sec / 2592000)}mo`;
  return `${Math.round(sec / 31536000)}y`;
}

const OAUTH_CHANNEL = "orch-oauth";
const OAUTH_STORAGE_KEY = "orch:oauth:last";
const OAUTH_PENDING_SESSION_KEY = "orch:oauth:pending";
const OAUTH_MAX_AGE_MS = 30_000;
const TOKEN_REFRESH_SKEW_SECS = 120;

interface OAuthOutcomePayload {
  kind: "connector";
  error?: string | null;
  ts?: number;
  nonce?: string;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function generateWebPkce(): Promise<{ codeVerifier: string; codeChallenge: string; state: string }> {
  const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
  const stateBytes = crypto.getRandomValues(new Uint8Array(16));
  const codeVerifier = toBase64Url(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  return {
    codeVerifier,
    codeChallenge: toBase64Url(new Uint8Array(digest)),
    state: toBase64Url(stateBytes),
  };
}

function jwtExpiry(token: string): number | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(b64)) as { exp?: number };
    return typeof json.exp === "number" ? json.exp : null;
  } catch {
    return null;
  }
}

function userDisplayFromDto(user: AuthUserDto): UserDisplay {
  const displayName = user.displayName?.trim() || user.email?.split("@")[0]?.trim() || "there";
  return {
    id: user.id,
    email: user.email ?? null,
    displayName,
    avatarUrl: user.photoUrl?.trim() || null,
    initial: displayName.charAt(0).toUpperCase() || "?",
  };
}

let webUser: UserDisplay | null = null;
let desktopUserId: string | null = null;
let cachedIdToken: string | null = null;
let cachedTokenExp = 0;
let webRefreshToken: string | null = null;
let refreshInFlight: Promise<string> | null = null;
let authReadyPromise: Promise<UserDisplay | null> | null = null;
let popupWatchTimer: number | null = null;
let lastOAuthDispatchedAt = 0;
const seenOAuthNonces = new Set<string>();
const pendingOAuth = new Map<"connector", OAuthOutcomePayload>();

type WebShellListeners = {
  "auth-changed": Set<(p: { user: UserDisplay | null; error: string | null }) => void>;
  "auth-error": Set<(p: { error: string }) => void>;
  "connector-changed": Set<(p: { error?: string | null }) => void>;
};

const webListeners: WebShellListeners = {
  "auth-changed": new Set(),
  "auth-error": new Set(),
  "connector-changed": new Set(),
};

function emitWeb<K extends keyof WebShellListeners>(
  name: K,
  payload: WebShellListeners[K] extends Set<(p: infer P) => void> ? P : never,
) {
  for (const fn of webListeners[name]) {
    (fn as (p: unknown) => void)(payload);
  }
}

class AuthHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let webAuthHydrated = false;

async function refreshWebTokenLocked(): Promise<string> {
  if (!webRefreshToken) throw new AuthHttpError(401, "You are signed out. Sign in again to continue.");
  const { data: parsed, response } = await publicCloudApi.POST("/auth/refresh", {
    body: { refreshToken: webRefreshToken },
  });
  if (!response.ok || !parsed) {
    if (response.status === 401) {
      const hadActiveSession = webAuthHydrated && webUser !== null;
      webRefreshToken = null;
      cachedIdToken = null;
      cachedTokenExp = 0;
      webUser = null;
      await clearStoredAuth();
      if (hadActiveSession) {
        authReadyPromise = Promise.resolve(null);
        emitWeb("auth-changed", {
          user: null,
          error: "Your session has expired. Please sign in again.",
        });
      }
    }
    throw new AuthHttpError(response.status, `Session refresh failed (HTTP ${response.status})`);
  }
  cachedIdToken = parsed.idToken;
  cachedTokenExp = jwtExpiry(parsed.idToken) ?? 0;
  if (parsed.refreshToken && parsed.refreshToken !== webRefreshToken) {
    const nextRefreshToken = parsed.refreshToken;
    webRefreshToken = nextRefreshToken;
    if (webUser) {
      await saveStoredAuth({
        refreshToken: nextRefreshToken,
        user: {
          id: webUser.id,
          email: webUser.email,
          displayName: webUser.displayName,
          photoUrl: webUser.avatarUrl,
        },
      });
    }
  }
  return parsed.idToken;
}

async function hydrateWebAuth(): Promise<UserDisplay | null> {
  try {
    const url = new URL(window.location.href);
    const code = url.searchParams.get("code")?.trim();
    const state = url.searchParams.get("state")?.trim();
    if (url.pathname === "/auth-callback" || (code && state)) {
      window.history.replaceState(null, "", "/");
      const pending = consumePendingPkce();
      if (!code || !state || !pending || pending.state !== state) {
        queueMicrotask(() => emitWeb("auth-error", { error: "Sign-in state mismatch. Please try again." }));
      } else {
        try {
          const { data: exchanged, response } = await publicCloudApi.POST("/auth/exchange", {
            body: { code, codeVerifier: pending.codeVerifier },
          });
          if (!response.ok || !exchanged) {
            throw new AuthHttpError(response.status, `Sign-in exchange failed (HTTP ${response.status})`);
          }
          cachedIdToken = exchanged.idToken;
          cachedTokenExp = jwtExpiry(exchanged.idToken) ?? 0;
          webRefreshToken = exchanged.refreshToken;
          webUser = userDisplayFromDto(exchanged.user);
          await saveStoredAuth({ refreshToken: exchanged.refreshToken, user: exchanged.user });
          queueMicrotask(() => emitWeb("auth-changed", { user: webUser, error: null }));
          return webUser;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          queueMicrotask(() => emitWeb("auth-error", { error: msg }));
        }
      }
    }

    const stored = await loadStoredAuth();
    if (!stored?.refreshToken || !stored.user?.id) {
      webUser = null;
      return null;
    }
    webRefreshToken = stored.refreshToken;
    webUser = userDisplayFromDto(stored.user);
    try {
      await refreshWebTokenLocked();
      return webUser;
    } catch (err) {
      if (err instanceof AuthHttpError && err.status === 401) {
        return null;
      }
      return webUser;
    }
  } finally {
    webAuthHydrated = true;
  }
}

function dispatchOAuthOutcome(payload: OAuthOutcomePayload, queueIfUnbound = false) {
  if (payload.ts && Date.now() - payload.ts > OAUTH_MAX_AGE_MS) return;
  if (payload.nonce) {
    if (seenOAuthNonces.has(payload.nonce)) return;
    seenOAuthNonces.add(payload.nonce);
  }
  lastOAuthDispatchedAt = Date.now();
  if (queueIfUnbound && webListeners["connector-changed"].size === 0) {
    pendingOAuth.set(payload.kind, payload);
    return;
  }
  pendingOAuth.delete(payload.kind);
  emitWeb("connector-changed", { error: payload.error ?? null });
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
    window.close();
    return true;
  }
  dispatchOAuthOutcome(payload, true);
  return false;
}

if (IS_WEB) {
  registerWebTokenGetter(async (forceRefresh = false) => {
    if (!authReadyPromise) authReadyPromise = hydrateWebAuth();
    await authReadyPromise;
    const now = Math.floor(Date.now() / 1000);
    if (!forceRefresh && cachedIdToken && cachedTokenExp > now + TOKEN_REFRESH_SKEW_SECS) {
      return cachedIdToken;
    }
    if (!refreshInFlight) {
      refreshInFlight = refreshWebTokenLocked().finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  });
} else {
  registerWebTokenGetter((forceRefresh = false) => commands.getAuthToken(forceRefresh));
}

function initDesktopContextMenus() {
  type Item = "Undo" | "Redo" | "Cut" | "Copy" | "Paste" | "SelectAll" | "Separator";
  const menus = new Map<string, Promise<Menu>>();
  const nativeMenu = (kind: "edit" | "read"): Promise<Menu> => {
    let menu = menus.get(kind);
    if (!menu) {
      const items: Item[] =
        kind === "edit"
          ? ["Undo", "Redo", "Separator", "Cut", "Copy", "Paste", "Separator", "SelectAll"]
          : ["Copy", "Separator", "SelectAll"];
      menu = Promise.all(items.map((item) => PredefinedMenuItem.new({ item }))).then((built) =>
        Menu.new({ items: built }),
      );
      menus.set(kind, menu);
    }
    return menu;
  };
  document.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const el = e.target instanceof Element ? e.target : null;
    if (el?.closest(EDITABLE)) void nativeMenu("edit").then((m) => m.popup());
    else if (el?.closest(".selectable") && window.getSelection()?.toString()) {
      void nativeMenu("read").then((m) => m.popup());
    }
  });
  document.addEventListener("selectstart", (e) => {
    const node = e.target as Node | null;
    const el = node instanceof Element ? node : node?.parentElement;
    if (!el?.closest(SELECTABLE)) e.preventDefault();
  });
  document.addEventListener("mousedown", (e) => {
    if (e.button === 1 && (e.target as Element).closest("a")) e.preventDefault();
  });
  document.addEventListener("dragstart", (e) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "IMG" || tag === "A") e.preventDefault();
  });
}

function createDesktopUpdater() {
  let snapshot: UpdaterStatusSnapshot = { status: "idle", version: "", percent: 0, error: null };
  let pendingUpdate: Update | null = null;
  let manualDownloadUrl: string | null = null;
  const listeners = new Set<(snap: UpdaterStatusSnapshot) => void>();
  const setSnap = (patch: Partial<UpdaterStatusSnapshot>) => {
    snapshot = { ...snapshot, ...patch };
    for (const fn of listeners) fn(snapshot);
  };
  return {
    subscribe(listener: (snap: UpdaterStatusSnapshot) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    async start() {
      if (["checking", "downloading", "installing"].includes(snapshot.status)) return;
      pendingUpdate = null;
      manualDownloadUrl = null;
      setSnap({ status: "checking", error: null, percent: 0 });
      if (IS_MAC) {
        try {
          const info = await commands.checkMacosUpdate();
          if (!info) return setSnap({ status: "none" });
          manualDownloadUrl = info.downloadUrl || "https://orch.live/orch-code";
          setSnap({ status: "manualUpdate", version: info.version, percent: 100 });
        } catch (e) {
          setSnap({ status: "failed", error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
      try {
        const update = await check();
        if (!update?.available) return setSnap({ status: "none" });
        pendingUpdate = update;
        setSnap({ status: "downloading", version: update.version, percent: 0 });
        let total = 0;
        let downloaded = 0;
        await update.download((ev) => {
          if (ev.event === "Started") {
            total = ev.data.contentLength ?? 0;
            downloaded = 0;
            setSnap({ percent: 0 });
          } else if (ev.event === "Progress") {
            downloaded += ev.data.chunkLength;
            if (total > 0) setSnap({ percent: Math.min(99, Math.round((downloaded / total) * 100)) });
          } else if (ev.event === "Finished") {
            setSnap({ percent: 100 });
          }
        });
        setSnap({ status: "readyToRestart" });
      } catch (e) {
        pendingUpdate = null;
        setSnap({ status: "failed", error: e instanceof Error ? e.message : String(e) });
      }
    },
    async apply() {
      if (snapshot.status === "manualUpdate") {
        await openUrl(manualDownloadUrl || "https://orch.live/orch-code");
        return;
      }
      if (snapshot.status !== "readyToRestart" || !pendingUpdate) return;
      setSnap({ status: "installing", error: null });
      try {
        await pendingUpdate.install();
        await relaunch();
      } catch (e) {
        setSnap({ status: "readyToRestart", error: e instanceof Error ? e.message : String(e) });
      }
    },
  };
}

const webTerminals = new Map<string, WebSocket>();
let webDictation: { capture: PcmCaptureHandle; ws: WebSocket } | null = null;
let webDictationStarting = false;
let webDictationEpoch = 0;

export function revokeAttachmentPreviews(items: PlatformAttachmentInput[]): void {
  for (const item of items) {
    if (item.previewUrl) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
}

function toWsBase(httpBase: string): string {
  return httpBase.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
}

function pathsToAttachments(paths: string[], imageExts: Set<string>): PlatformAttachmentInput[] {
  return paths.map((path) => {
    const name = getBasename(path);
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
    return { path, name, isImage: imageExts.has(ext) };
  });
}

function filesToAttachments(files: File[], imageSet: Set<string>): PlatformAttachmentInput[] {
  return files.map((file) => {
    const dot = file.name.lastIndexOf(".");
    const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : "";
    const isImage = imageSet.has(ext) || file.type.startsWith("image/");
    return {
      path: `web:${file.name}:${file.size}:${file.lastModified}`,
      name: getBasename(file.name),
      isImage,
      file,
      previewUrl: isImage ? URL.createObjectURL(file) : undefined,
    };
  });
}

export const native = {
  isWeb: IS_WEB,
  updater: IS_WEB ? null : createDesktopUpdater(),

  initApp(): boolean {
    if (IS_WEB) {
      if (consumeOAuthReturn()) return false;
      if (typeof BroadcastChannel !== "undefined") {
        const bc = new BroadcastChannel(OAUTH_CHANNEL);
        bc.onmessage = (ev) => {
          if (ev.data?.kind === "connector") dispatchOAuthOutcome(ev.data as OAuthOutcomePayload);
        };
      }
      window.addEventListener("storage", (ev) => {
        if (ev.key !== OAUTH_STORAGE_KEY || !ev.newValue) return;
        try {
          const parsed = JSON.parse(ev.newValue) as OAuthOutcomePayload;
          if (parsed.kind === "connector") dispatchOAuthOutcome(parsed);
        } catch {
        }
      });
      const maybeRefresh = () => {
        if (!webRefreshToken || refreshInFlight) return;
        const now = Math.floor(Date.now() / 1000);
        if (!cachedIdToken || cachedTokenExp <= now + TOKEN_REFRESH_SKEW_SECS) {
          refreshInFlight = refreshWebTokenLocked().finally(() => {
            refreshInFlight = null;
          });
          void refreshInFlight.catch(() => {});
        }
      };
      window.setInterval(maybeRefresh, 60_000);
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") maybeRefresh();
      });
      return true;
    }

    initDesktopContextMenus();
    return true;
  },

  async showMainWindow(): Promise<void> {
    if (IS_WEB) return;
    const win = getCurrentWindow();
    await win.show().then(() => win.setFocus());
  },

  getWindowControls(): WindowControls | null {
    if (IS_WEB) return null;
    const win = getCurrentWindow();
    return {
      isMaximized: () => win.isMaximized(),
      onResized: (cb) => win.onResized(cb),
      minimize: () => win.minimize(),
      toggleMaximize: () => win.toggleMaximize(),
      close: () => win.close(),
    };
  },

  async onAuthChanged(cb: (p: { user: UserDisplay | null; error: string | null }) => void): Promise<() => void> {
    if (IS_WEB) {
      webListeners["auth-changed"].add(cb);
      return () => webListeners["auth-changed"].delete(cb);
    }
    return listen<{ user: AuthUserDto | null; error: string | null }>("auth-changed", (ev) => {
      const user = ev.payload.user ? userDisplayFromDto(ev.payload.user) : null;
      desktopUserId = user?.id ?? null;
      cb({ user, error: ev.payload.error });
    });
  },

  async onAuthError(cb: (p: { error: string }) => void): Promise<() => void> {
    if (IS_WEB) {
      webListeners["auth-error"].add(cb);
      return () => webListeners["auth-error"].delete(cb);
    }
    return listen<{ error: string }>("auth-error", (ev) => cb(ev.payload));
  },

  async onConnectorChanged(cb: (p: { error?: string | null }) => void): Promise<() => void> {
    if (IS_WEB) {
      webListeners["connector-changed"].add(cb);
      const pending = pendingOAuth.get("connector");
      if (pending) {
        pendingOAuth.delete("connector");
        queueMicrotask(() => dispatchOAuthOutcome(pending));
      }
      return () => webListeners["connector-changed"].delete(cb);
    }
    return listen<{ error?: string | null }>("connector-changed", (ev) => cb(ev.payload));
  },

  async onWorkspaceFilesChanged(cb: () => void): Promise<() => void> {
    if (IS_WEB) return () => {};
    return listen("workspace-files-changed", () => cb());
  },

  async onNavigate(cb: (p: { view: "chat" | "integrations"; sessionId?: string | null }) => void): Promise<() => void> {
    if (IS_WEB) {
      const onPopState = () => {
        const path = window.location.pathname.replace(/\/+$/, "").toLowerCase();
        const sessionId = new URLSearchParams(window.location.search).get("session")?.trim() || null;
        cb({ view: path === "/integrations" ? "integrations" : "chat", sessionId });
      };
      window.addEventListener("popstate", onPopState);
      return () => window.removeEventListener("popstate", onPopState);
    }
    return listen<{ view?: string; sessionId?: string | null }>("orch-navigate", (ev) => {
      const view = ev.payload?.view === "integrations" ? "integrations" : "chat";
      cb({ view, sessionId: ev.payload?.sessionId ?? null });
    });
  },

  async getAuthUser(): Promise<UserDisplay | null> {
    if (IS_WEB) {
      if (!authReadyPromise) authReadyPromise = hydrateWebAuth();
      return authReadyPromise;
    }
    const raw = await commands.getAuthUser();
    const user = raw ? userDisplayFromDto(raw) : null;
    desktopUserId = user?.id ?? null;
    return user;
  },

  async signInWithGoogle(): Promise<void> {
    if (IS_WEB) {
      const pkce = await generateWebPkce();
      savePendingPkce({ codeVerifier: pkce.codeVerifier, state: pkce.state });
      const u = new URL(`${WEB_SIGNIN_BASE_URL}/signin`);
      u.searchParams.set("platform", "web");
      u.searchParams.set("redirect_uri", `${window.location.origin}/auth-callback`);
      u.searchParams.set("code_challenge", pkce.codeChallenge);
      u.searchParams.set("state", pkce.state);
      window.location.assign(u.toString());
      return;
    }
    const url = await commands.getOauthUrl();
    await openUrl(url);
  },

  async signOutAuth(): Promise<void> {
    if (IS_WEB) {
      webUser = null;
      cachedIdToken = null;
      cachedTokenExp = 0;
      webRefreshToken = null;
      authReadyPromise = Promise.resolve(null);
      await clearStoredAuth();
      emitWeb("auth-changed", { user: null, error: null });
      return;
    }
    desktopUserId = null;
    await commands.signOutAuth();
  },

  resolveLocalDir: (path: string) =>
    IS_WEB ? Promise.reject(new Error("Local workspaces require Orch Desktop")) : commands.resolveLocalDir(path),

  createLocalWorkspace: (parentDir: string, folderName: string, initGit: boolean) =>
    IS_WEB
      ? Promise.reject(new Error("Local workspaces require Orch Desktop"))
      : commands.createLocalWorkspace(parentDir, folderName, initGit),

  async readLocalFileBytes(path: string): Promise<{ bytes: Uint8Array; mimeType: string }> {
    if (IS_WEB) throw new Error("Local files require Orch Desktop");
    const res = await commands.readLocalFileBytes(path);
    return { bytes: new Uint8Array(res.bytes), mimeType: res.mimeType };
  },

  async pickDirectory(): Promise<string | null> {
    if (IS_WEB) return null;
    const selected = await openDialog({ directory: true, multiple: false });
    return typeof selected === "string" ? selected : null;
  },

  async pickAttachmentFiles(options: {
    imagesOnly: boolean;
    imageExts: string[];
  }): Promise<PlatformAttachmentInput[]> {
    if (IS_WEB) {
      return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.multiple = true;
        if (options.imagesOnly && options.imageExts.length > 0) {
          input.accept = options.imageExts.map((e) => `.${e}`).join(",");
        }
        const imageSet = new Set(options.imageExts);
        let settled = false;
        const done = (items: PlatformAttachmentInput[]) => {
          if (settled) return;
          settled = true;
          resolve(items);
        };
        input.onchange = () => done(filesToAttachments(Array.from(input.files ?? []), imageSet));
        input.addEventListener("cancel", () => done([]));
        input.click();
      });
    }
    const selected = await openDialog({
      multiple: true,
      ...(options.imagesOnly && options.imageExts.length > 0
        ? { filters: [{ name: "Images", extensions: options.imageExts }] }
        : {}),
    });
    if (!selected) return [];
    const paths = Array.isArray(selected) ? selected : [selected];
    return pathsToAttachments(paths, new Set(options.imageExts));
  },

  async onAttachmentDrop(handler: (items: PlatformAttachmentInput[]) => void): Promise<() => void> {
    if (IS_WEB) {
      const onDragOver = (e: DragEvent) => {
        if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
      };
      const onDrop = (e: DragEvent) => {
        const files = Array.from(e.dataTransfer?.files ?? []);
        if (files.length === 0) return;
        e.preventDefault();
        handler(filesToAttachments(files, DEFAULT_IMAGE_EXTS));
      };
      window.addEventListener("dragover", onDragOver);
      window.addEventListener("drop", onDrop);
      return () => {
        window.removeEventListener("dragover", onDragOver);
        window.removeEventListener("drop", onDrop);
      };
    }
    return getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== "drop") return;
      handler(pathsToAttachments(event.payload.paths ?? [], DEFAULT_IMAGE_EXTS));
    });
  },

  localFileUrl: (path: string) => (IS_WEB ? null : convertFileSrc(path)),

  async openTerminal(
    target: OrchTarget,
    id: string,
    workspace: string,
    cols: number,
    rows: number,
    onEvent: (evt: TerminalEvent) => void,
  ): Promise<void> {
    webTerminals.get(id)?.close();
    webTerminals.delete(id);
    if (!IS_WEB) await commands.orchTerminalClose(id).catch(() => {});
    if (!IS_WEB && target === "local") {
      const channel = new Channel<TerminalEvent>();
      channel.onmessage = onEvent;
      return invoke("orch_terminal_open", { id, workspace, cols, rows, onEvent: channel });
    }
    const { data, error } = await cloudApi.POST("/cloud/terminal/ticket");
    if (error || !data) throw new Error("Failed to acquire terminal ticket");
    const wsUrl = new URL(`${toWsBase(GCP_FUNCTIONS_URL)}/cloud/terminal`);
    wsUrl.searchParams.set("workspace", workspace);
    wsUrl.searchParams.set("cols", String(cols));
    wsUrl.searchParams.set("rows", String(rows));
    wsUrl.searchParams.set("ticket", data.ticket);
    const ws = new WebSocket(wsUrl.toString());
    ws.binaryType = "arraybuffer";
    webTerminals.set(id, ws);
    const decoder = new TextDecoder();
    ws.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        const text = decoder.decode(ev.data, { stream: true });
        if (text) onEvent({ type: "data", data: text });
      } else if (typeof ev.data === "string") {
        try {
          const parsed = JSON.parse(ev.data) as { type?: string; message?: string };
          if (parsed.type === "exit") {
            webTerminals.delete(id);
            ws.close();
            onEvent({ type: "exit" });
          } else if (parsed.type === "error") {
            onEvent({ type: "error", message: parsed.message ?? "Terminal error" });
          }
        } catch {
        }
      }
    };
    ws.onerror = () => onEvent({ type: "error", message: "Terminal WebSocket error" });
    ws.onclose = () => {
      if (webTerminals.get(id) === ws) {
        webTerminals.delete(id);
        onEvent({ type: "exit" });
      }
    };
  },

  async terminalWrite(id: string, data: string): Promise<void> {
    const ws = webTerminals.get(id);
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(new TextEncoder().encode(data));
      }
      return;
    }
    if (!IS_WEB) await commands.orchTerminalWrite(id, data);
  },

  async terminalResize(id: string, cols: number, rows: number): Promise<void> {
    const ws = webTerminals.get(id);
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
      return;
    }
    if (!IS_WEB) await commands.orchTerminalResize(id, cols, rows);
  },

  async terminalClose(id: string): Promise<void> {
    const ws = webTerminals.get(id);
    if (ws) {
      webTerminals.delete(id);
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "close" }));
      } catch {
      }
      ws.close();
      return;
    }
    if (!IS_WEB) await commands.orchTerminalClose(id);
  },

  async startDictation(onEvent: (evt: DictationEvent) => void): Promise<void> {
    if (!IS_WEB) {
      const channel = new Channel<DictationEvent>();
      channel.onmessage = onEvent;
      return invoke("start_dictation", { onEvent: channel });
    }
    if (webDictation || webDictationStarting) return;
    webDictationStarting = true;
    const myEpoch = ++webDictationEpoch;
    try {
      const { data, error } = await cloudApi.POST("/transcribe/ticket");
      if (error || !data) throw new Error("Failed to acquire dictation ticket");
      if (myEpoch !== webDictationEpoch) return;
      const wsUrl = new URL(`${toWsBase(GCP_FUNCTIONS_URL)}/transcribe/stream`);
      wsUrl.searchParams.set("ticket", data.ticket);
      const ws = new WebSocket(wsUrl.toString());
      ws.binaryType = "arraybuffer";
      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          try {
            const parsed = JSON.parse(ev.data) as DictationEvent;
            if (parsed.type === "stopped" || parsed.type === "error") {
              const cur = webDictation;
              if (cur?.ws === ws) {
                webDictation = null;
                void cur.capture.stop().catch(() => {});
              }
            }
            onEvent(parsed);
          } catch {
          }
        }
      };
      ws.onerror = () => onEvent({ type: "error", message: "Dictation WebSocket error" });
      ws.onclose = () => {
        const cur = webDictation;
        if (cur?.ws === ws) {
          webDictation = null;
          void cur.capture.stop().catch(() => {});
          onEvent({ type: "stopped" });
        }
      };
      let capture: PcmCaptureHandle;
      try {
        capture = await startPcm16Capture((pcm16) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(pcm16);
        });
      } catch (err) {
        ws.onclose = null;
        ws.onerror = null;
        ws.onmessage = null;
        ws.close();
        throw err;
      }
      if (myEpoch !== webDictationEpoch) {
        await capture.stop().catch(() => {});
        ws.onclose = null;
        ws.onerror = null;
        ws.onmessage = null;
        ws.close();
        return;
      }
      webDictation = { capture, ws };
    } finally {
      if (myEpoch === webDictationEpoch) {
        webDictationStarting = false;
      }
    }
  },

  async stopDictation(): Promise<void> {
    if (!IS_WEB) {
      await commands.stopDictation();
      return;
    }
    webDictationEpoch += 1;
    webDictationStarting = false;
    const cur = webDictation;
    if (!cur) return;
    webDictation = null;
    await cur.capture.stop().catch(() => {});
    if (cur.ws.readyState === WebSocket.OPEN) {
      cur.ws.send(JSON.stringify({ type: "stop" }));
    } else {
      cur.ws.close();
    }
  },

  async openConnectorOAuth(redirectUrl: string): Promise<void> {
    if (!IS_WEB) return openUrl(redirectUrl);
    if (popupWatchTimer !== null) {
      window.clearInterval(popupWatchTimer);
      popupWatchTimer = null;
    }
    const startedAt = Date.now();
    const w = 620;
    const h = 740;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    const popup = window.open(redirectUrl, "orch-oauth", `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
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
          if (lastOAuthDispatchedAt < startedAt) dispatchOAuthOutcome({ kind: "connector", error: null });
        }, 400);
      } else if (Date.now() - startedAt > 5 * 60_000 && popupWatchTimer !== null) {
        window.clearInterval(popupWatchTimer);
        popupWatchTimer = null;
      }
    }, 500);
  },

  async openExternal(url: string): Promise<void> {
    if (IS_WEB) window.open(url, "_blank", "noopener,noreferrer");
    else await openUrl(url);
  },

  getUserPref(key: string, scoped = false): string | null {
    try {
      const uid = scoped ? (IS_WEB ? (webUser?.id ?? null) : desktopUserId) : null;
      const prefix = uid ? `orch:pref:${uid}:` : "orch:pref:";
      return localStorage.getItem(`${prefix}${key}`);
    } catch {
      return null;
    }
  },

  setUserPref(key: string, value: string, scoped = false): void {
    try {
      const uid = scoped ? (IS_WEB ? (webUser?.id ?? null) : desktopUserId) : null;
      const prefix = uid ? `orch:pref:${uid}:` : "orch:pref:";
      localStorage.setItem(`${prefix}${key}`, value);
    } catch {
    }
  },
};
