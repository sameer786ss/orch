import type { AuthUserDto, BootstrapResponseDto } from "@orch/api-client";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { IS_WEB, WEB_SIGNIN_BASE_URL } from "./env";
import { toUserDisplay, type UserDisplay } from "./native";
import { setSentryUser } from "./sentry";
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
  } catch {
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
  } catch {
    // ignore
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
  } catch {
    // ignore
  }
}

function savePendingPkce(pkce: PendingPkce): void {
  try {
    sessionStorage.setItem(PKCE_KEY, JSON.stringify(pkce));
  } catch {
    // ignore
  }
}

function consumePendingPkce(): PendingPkce | null {
  try {
    const raw = sessionStorage.getItem(PKCE_KEY);
    sessionStorage.removeItem(PKCE_KEY);
    return raw ? (JSON.parse(raw) as PendingPkce) : null;
  } catch {
    return null;
  }
}

interface WebTokenCache {
  idToken: string;
  refreshToken: string;
  expiresAt: number;
}

let webTokens: WebTokenCache | null = null;
let unsubDesktopAuth: (() => void) | null = null;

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
  getAccessToken: () => Promise<string | null>;
  consumeInitialBootstrap: () => BootstrapResponseDto | null;
}

registerWebTokenGetter(async () => {
  if (!webTokens) return null;
  if (webTokens.expiresAt - Date.now() < 60_000) {
    const { data, error } = await publicCloudApi.POST("/v1/auth/refresh", {
      body: { refreshToken: webTokens.refreshToken },
    });
    if (error || !data) {
      webTokens = null;
      await clearStoredAuth();
      return null;
    }
    webTokens = {
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      expiresAt: Date.now() + (data.expiresIn || 3600) * 1000,
    };
    await saveStoredAuth({ refreshToken: data.refreshToken, user: data.user });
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

export const useAuthStore = create(
  immer<AuthState & AuthActions>((set, get) => ({
    status: "loading",
    user: null,
    signingIn: false,
    error: null,
    initialBootstrap: null,

    initialize: async () => {
      if (!IS_WEB && window.orchDesktop) {
        unsubDesktopAuth?.();
        unsubDesktopAuth = window.orchDesktop.onAuthUpdated((tokens) => {
          if (!tokens) {
            setSentryUser(null);
            set((s) => {
              s.status = "signedOut";
              s.user = null;
              s.signingIn = false;
              s.initialBootstrap = null;
            });
            useWorkspaceStore.getState().reset();
          } else {
            void finalizeAuthenticatedUser(tokens.user, set);
          }
        });

        try {
          const existing = await window.orchDesktop.getAuthState();
          if (existing) {
            const refreshed = await window.orchDesktop.refreshAuth().catch(() => existing);
            if (refreshed) {
              await finalizeAuthenticatedUser(refreshed.user, set);
              return;
            }
          }
        } catch {
          // fall through to signedOut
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
            set((s) => {
              s.status = "signedOut";
              s.error = err;
            });
            return;
          }
          if (code && state && pkce && state === pkce.state) {
            const { data, error } = await publicCloudApi.POST("/v1/auth/exchange", {
              body: { code, codeVerifier: pkce.verifier },
            });
            if (error || !data) {
              throw new Error(errorMessage(error ?? "Sign-in failed"));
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
        }

        const stored = await loadStoredAuth();
        if (stored?.refreshToken) {
          const { data, error } = await publicCloudApi.POST("/v1/auth/refresh", {
            body: { refreshToken: stored.refreshToken },
          });
          if (!error && data) {
            webTokens = {
              idToken: data.idToken,
              refreshToken: data.refreshToken,
              expiresAt: Date.now() + (data.expiresIn || 3600) * 1000,
            };
            await saveStoredAuth({ refreshToken: data.refreshToken, user: data.user });
            await finalizeAuthenticatedUser(data.user, set);
            return;
          }
          await clearStoredAuth();
        }
      } catch (e) {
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
      set((s) => {
        s.signingIn = true;
        s.error = null;
      });

      try {
        if (!IS_WEB && window.orchDesktop) {
          await window.orchDesktop.openSignIn();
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
      useWorkspaceStore.getState().reset();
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
