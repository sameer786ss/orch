import type { AuthUserDto, BootstrapResponseDto } from "@orch/api-client";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useArtifactsStore } from "./artifacts";
import { useConnectorsStore } from "./connectors";
import { IS_WEB, WEB_SIGNIN_BASE_URL } from "./env";
import { toUserDisplay, type UserDisplay } from "./native";
import {
  addSentryBreadcrumb,
  captureSentryError,
  captureSentryMessage,
  setSentryUser,
} from "./sentry";
import {
  cloudApi,
  errorMessage,
  publicCloudApi,
  registerWebTokenGetter,
} from "./transport";
import { useWorkspaceStore } from "./workspaces";

export type AuthStatus = "loading" | "signedOut" | "signedIn";

interface StoredAuthSession {
  refreshToken: string;
  user: AuthUserDto;
}

interface PendingPkce {
  verifier: string;
  state: string;
  redirectUri: string;
}

const DB_NAME = "orch-auth-db";
const STORE_NAME = "kv";
const SESSION_KEY = "session";
const PKCE_KEY = "orch.auth.pkce";

function openAuthDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB unavailable"));
  });
}

async function loadStoredAuth(): Promise<StoredAuthSession | null> {
  if (typeof window !== "undefined" && window.orchDesktop) {
    const tokens = await window.orchDesktop.getAuthState();
    return tokens ? { refreshToken: tokens.refreshToken, user: tokens.user } : null;
  }
  try {
    const db = await openAuthDb();
    return await new Promise<StoredAuthSession | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(SESSION_KEY);
      req.onsuccess = () => resolve((req.result as StoredAuthSession | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    captureSentryError(err, { area: "auth", action: "load_stored_auth", level: "warning" });
    return null;
  }
}

async function saveStoredAuth(session: StoredAuthSession): Promise<void> {
  if (typeof window !== "undefined" && window.orchDesktop) return;
  try {
    const db = await openAuthDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(session, SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    captureSentryError(err, { area: "auth", action: "save_stored_auth", level: "warning" });
  }
}

async function clearStoredAuth(): Promise<void> {
  if (typeof window !== "undefined" && window.orchDesktop) {
    await window.orchDesktop.clearAuth();
    return;
  }
  try {
    const db = await openAuthDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(SESSION_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    captureSentryError(err, { area: "auth", action: "clear_stored_auth", level: "warning" });
  }
}

function savePendingPkce(pkce: PendingPkce): void {
  try {
    sessionStorage.setItem(PKCE_KEY, JSON.stringify(pkce));
  } catch (err) {
    captureSentryError(err, { area: "auth", action: "save_pending_pkce", level: "warning" });
  }
}

function consumePendingPkce(): PendingPkce | null {
  try {
    const raw = sessionStorage.getItem(PKCE_KEY);
    sessionStorage.removeItem(PKCE_KEY);
    return raw ? (JSON.parse(raw) as PendingPkce) : null;
  } catch (err) {
    captureSentryError(err, { area: "auth", action: "consume_pending_pkce", level: "warning" });
    return null;
  }
}

interface WebTokenCache {
  idToken: string;
  refreshToken: string;
  expiresAt: number;
}

type WebRefreshResult =
  | { ok: true; tokens: WebTokenCache; user: AuthUserDto }
  | { ok: false; revoked: boolean };

let webTokens: WebTokenCache | null = null;
let inflightWebRefresh: Promise<WebRefreshResult> | null = null;
let inflightFinalize: { userId: string; promise: Promise<void> } | null = null;
let unsubDesktopAuth: (() => void) | null = null;
let unsubDesktopDeepLink: (() => void) | null = null;
const authResetHandlers = new Set<() => void>();

export function registerAuthResetHandler(handler: () => void): void {
  authResetHandlers.add(handler);
}

function resetAllUserStores(): void {
  useWorkspaceStore.getState().reset();
  useConnectorsStore.getState().reset();
  useArtifactsStore.getState().reset();
  for (const handler of authResetHandlers) {
    handler();
  }
}

async function refreshWebSession(refreshToken: string): Promise<WebRefreshResult> {
  if (inflightWebRefresh) return inflightWebRefresh;
  const run = (async (): Promise<WebRefreshResult> => {
    try {
      const { data, error, response } = await publicCloudApi.POST("/v1/auth/refresh", {
        body: { refreshToken },
      });
      if (error || !data) {
        const revoked = response.status === 401 || response.status === 403;
        if (revoked) {
          addSentryBreadcrumb("auth", "web session revoked during refresh", {
            status: response.status,
          }, "warning");
          webTokens = null;
          await clearStoredAuth();
        } else {
          captureSentryError(error ?? "Token refresh failed", {
            area: "auth",
            action: "refresh_web_session",
            status: response.status,
          });
        }
        return { ok: false, revoked };
      }
      const next: WebTokenCache = {
        idToken: data.idToken,
        refreshToken: data.refreshToken,
        expiresAt: Date.now() + (data.expiresIn || 3600) * 1000,
      };
      webTokens = next;
      await saveStoredAuth({ refreshToken: data.refreshToken, user: data.user });
      return { ok: true, tokens: next, user: data.user };
    } catch (err) {
      captureSentryError(err, { area: "auth", action: "refresh_web_session" });
      return { ok: false, revoked: false };
    }
  })().finally(() => {
    if (inflightWebRefresh === run) {
      inflightWebRefresh = null;
    }
  });
  inflightWebRefresh = run;
  return run;
}

function toBase64Url(bytes: Uint8Array): string {
  let str = "";
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function generateWebPkce(): Promise<{ verifier: string; challenge: string; state: string }> {
  const vBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = toBase64Url(vBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  const state = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  return { verifier, challenge, state };
}

interface AuthState {
  status: AuthStatus;
  user: UserDisplay | null;
  signingIn: boolean;
  error: string | null;
  initialBootstrap: BootstrapResponseDto | null;
}

interface AuthActions {
  initialize: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  handleSessionRevoked: () => void;
  getAccessToken: () => Promise<string | null>;
  consumeInitialBootstrap: () => BootstrapResponseDto | null;
}

registerWebTokenGetter(async () => {
  if (!webTokens) return null;
  if (webTokens.expiresAt - Date.now() < 60_000) {
    const res = await refreshWebSession(webTokens.refreshToken);
    if (res.ok) return res.tokens.idToken;
    if (res.revoked) {
      useAuthStore.getState().handleSessionRevoked();
      return null;
    }
    return webTokens?.idToken ?? null;
  }
  return webTokens.idToken;
});

async function finalizeAuthenticatedUser(
  user: AuthUserDto,
  set: (fn: (state: AuthState) => void) => void,
): Promise<void> {
  const { data, error } = await cloudApi.GET("/v1/bootstrap");
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to bootstrap account"));
  }
  const display = toUserDisplay(user);
  setSentryUser(display.id);
  set((s) => {
    s.status = "signedIn";
    s.user = display;
    s.signingIn = false;
    s.error = null;
    s.initialBootstrap = data;
  });
  await useWorkspaceStore.getState().initialize(data.projects);
}

function ensureAuthenticatedUser(
  user: AuthUserDto,
  set: (fn: (state: AuthState) => void) => void,
  get: () => AuthState & AuthActions,
): Promise<void> {
  const state = get();
  if (state.status === "signedIn" && state.user?.id === user.id) {
    const display = toUserDisplay(user);
    set((s) => {
      s.user = display;
      s.signingIn = false;
    });
    return Promise.resolve();
  }
  if (inflightFinalize && inflightFinalize.userId === user.id) {
    return inflightFinalize.promise;
  }
  const promise = finalizeAuthenticatedUser(user, set).finally(() => {
    if (inflightFinalize?.promise === promise) {
      inflightFinalize = null;
    }
  });
  inflightFinalize = { userId: user.id, promise };
  return promise;
}

export const useAuthStore = create(
  immer<AuthState & AuthActions>((set, get) => ({
    status: "loading",
    user: null,
    signingIn: false,
    error: null,
    initialBootstrap: null,

    handleSessionRevoked: () => {
      webTokens = null;
      setSentryUser(null);
      resetAllUserStores();
      set((s) => {
        s.status = "signedOut";
        s.user = null;
        s.signingIn = false;
        s.initialBootstrap = null;
      });
    },

    initialize: async () => {
      if (!IS_WEB && window.orchDesktop) {
        unsubDesktopAuth?.();
        unsubDesktopDeepLink?.();
        unsubDesktopDeepLink = window.orchDesktop.onDeepLink(({ url, error }) => {
          if (!error) return;
          try {
            const parsed = new URL(url);
            if (
              parsed.protocol === "orch:" &&
              parsed.hostname.toLowerCase() === "auth-callback"
            ) {
              captureSentryMessage(error, {
                area: "auth",
                action: "desktop_auth_callback_error",
                level: "error",
              });
              set((s) => {
                s.signingIn = false;
                s.error = error;
              });
            }
          } catch {
            // ignore malformed deep link URL
          }
        });
        unsubDesktopAuth = window.orchDesktop.onAuthUpdated((tokens) => {
          if (!tokens) {
            get().handleSessionRevoked();
          } else {
            void ensureAuthenticatedUser(tokens.user, set, get).catch((err) => {
              captureSentryError(err, { area: "auth", action: "desktop_finalize_user" });
              set((s) => {
                s.signingIn = false;
                if (s.status !== "signedIn") {
                  s.status = "signedOut";
                  s.user = null;
                }
                s.error = errorMessage(err);
              });
            });
          }
        });

        try {
          const existing = await window.orchDesktop.getAuthState();
          if (existing) {
            const refreshed = await window.orchDesktop.refreshAuth().catch((err) => {
              captureSentryError(err, { area: "auth", action: "desktop_refresh_init" });
              return null;
            });
            const active = refreshed ?? (await window.orchDesktop.getAuthState());
            if (active) {
              await ensureAuthenticatedUser(active.user, set, get);
              return;
            }
          }
        } catch (e) {
          captureSentryError(e, { area: "auth", action: "desktop_initialize" });
          set((s) => {
            s.error = errorMessage(e);
          });
        }
        set((s) => {
          s.status = "signedOut";
          s.user = null;
        });
        return;
      }

      try {
        const url = new URL(window.location.href);
        if (url.pathname === "/auth-callback") {
          const code = url.searchParams.get("code")?.trim();
          const state = url.searchParams.get("state")?.trim();
          const err = url.searchParams.get("error")?.trim();
          const pkce = consumePendingPkce();
          window.history.replaceState(null, "", "/");

          if (err) {
            captureSentryMessage(err, {
              area: "auth",
              action: "web_auth_callback_error",
              level: "error",
            });
            set((s) => {
              s.status = "signedOut";
              s.error = err;
            });
            return;
          }
          if (code && state && pkce && state === pkce.state) {
            const { data, error, response } = await publicCloudApi.POST("/v1/auth/exchange", {
              body: { code, codeVerifier: pkce.verifier },
            });
            if (error || !data) {
              throw Object.assign(new Error(errorMessage(error ?? "Sign-in failed")), {
                status: response.status,
              });
            }
            webTokens = {
              idToken: data.idToken,
              refreshToken: data.refreshToken,
              expiresAt: Date.now() + (data.expiresIn || 3600) * 1000,
            };
            await saveStoredAuth({ refreshToken: data.refreshToken, user: data.user });
            await finalizeAuthenticatedUser(data.user, set);
            return;
          }
          captureSentryMessage("Web auth callback PKCE verification failed", {
            area: "auth",
            action: "web_auth_pkce_mismatch",
            level: "warning",
            extra: { hasCode: Boolean(code), hasState: Boolean(state), hasPkce: Boolean(pkce) },
          });
          set((s) => {
            s.status = "signedOut";
            s.user = null;
            s.error = "Sign-in verification failed. Please try again.";
          });
          return;
        }

        const stored = await loadStoredAuth();
        if (stored?.refreshToken) {
          const refreshed = await refreshWebSession(stored.refreshToken);
          if (refreshed.ok) {
            await finalizeAuthenticatedUser(refreshed.user, set);
            return;
          }
        }
      } catch (e) {
        captureSentryError(e, { area: "auth", action: "web_initialize" });
        set((s) => {
          s.error = errorMessage(e);
        });
      }

      set((s) => {
        s.status = "signedOut";
        s.user = null;
      });
    },

    signInWithGoogle: async () => {
      if (get().signingIn) return;
      addSentryBreadcrumb("auth", "sign in with google clicked");
      set((s) => {
        s.signingIn = true;
        s.error = null;
      });

      try {
        if (!IS_WEB && window.orchDesktop) {
          await window.orchDesktop.openSignIn();
          set((s) => {
            s.signingIn = false;
          });
          return;
        }
        const { verifier, challenge, state } = await generateWebPkce();
        const redirectUri = `${window.location.origin}/auth-callback`;
        savePendingPkce({ verifier, state, redirectUri });
        const target = new URL("/signin", WEB_SIGNIN_BASE_URL);
        target.searchParams.set("platform", "web");
        target.searchParams.set("redirect_uri", redirectUri);
        target.searchParams.set("code_challenge", challenge);
        target.searchParams.set("state", state);
        window.location.assign(target.toString());
      } catch (e) {
        captureSentryError(e, { area: "auth", action: "start_sign_in" });
        set((s) => {
          s.signingIn = false;
          s.error = errorMessage(e);
        });
      }
    },

    signOut: async () => {
      webTokens = null;
      if (!IS_WEB && window.orchDesktop) {
        await window.orchDesktop.clearAuth().catch(() => false);
      } else {
        await clearStoredAuth();
      }
      setSentryUser(null);
      resetAllUserStores();
      set((s) => {
        s.status = "signedOut";
        s.user = null;
        s.signingIn = false;
        s.error = null;
        s.initialBootstrap = null;
      });
    },

    getAccessToken: async () => {
      if (!IS_WEB && window.orchDesktop) {
        const t = await window.orchDesktop.getAuthState();
        return t?.idToken ?? null;
      }
      return webTokens?.idToken ?? null;
    },

    consumeInitialBootstrap: () => {
      const boot = get().initialBootstrap;
      if (boot) {
        set((s) => {
          s.initialBootstrap = null;
        });
      }
      return boot;
    },
  })),
);
