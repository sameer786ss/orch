import type { AuthUserDto } from "@orch/api-client";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { registerAuthResetHandler, runAuthResetHandlers } from "./authReset";
import { registerWebPush } from "./push";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import { setSentryUser } from "./sentry";
import { api, errorMessage } from "./transport";
import { toUserDisplay, type UserDisplay } from "./utils";

export { registerAuthResetHandler };

export type AuthStatus = "loading" | "signedOut" | "signedIn";

let inflightFinalize: { userId: string; promise: Promise<void> } | null = null;
let cleanupDesktopSignInWait: (() => void) | null = null;

function clearDesktopSignInWait(): void {
  cleanupDesktopSignInWait?.();
  cleanupDesktopSignInWait = null;
}

function resetAllUserStores(): void {
  queryClient.clear();
  runAuthResetHandlers();
}

interface AuthState {
  status: AuthStatus;
  user: UserDisplay | null;
  signingIn: boolean;
  manualSignOut: boolean;
  error: string | null;
}

interface AuthActions {
  initialize: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  handleSessionRevoked: () => void;
}

async function finalizeAuthenticatedUser(
  user: AuthUserDto,
  set: (fn: (state: AuthState) => void) => void,
): Promise<void> {
  const { data, error } = await api.GET("/v1/bootstrap");
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to bootstrap account"));
  }
  queryClient.setQueryData(queryKeys.bootstrap, data);
  queryClient.setQueryData(queryKeys.threads, data.threads);
  queryClient.setQueryData(queryKeys.workspaces, data.workspaces);
  queryClient.setQueryData(queryKeys.budget, data.budget);

  if (
    runtime.kind === "web" &&
    data.vapidPublicKey &&
    typeof Notification !== "undefined" &&
    Notification.permission === "granted"
  ) {
    void registerWebPush(data.vapidPublicKey);
  }

  clearDesktopSignInWait();
  const display = toUserDisplay(user);
  setSentryUser(display.id);
  set((s) => {
    s.status = "signedIn";
    s.user = display;
    s.signingIn = false;
    s.manualSignOut = false;
    s.error = null;
  });
}

function ensureAuthenticatedUser(
  user: AuthUserDto,
  set: (fn: (state: AuthState) => void) => void,
  get: () => AuthState & AuthActions,
): Promise<void> {
  const state = get();
  if (state.status === "signedIn" && state.user?.id === user.id) {
    clearDesktopSignInWait();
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
    manualSignOut: false,
    error: null,

    handleSessionRevoked: () => {
      clearDesktopSignInWait();
      setSentryUser(null);
      resetAllUserStores();
      set((s) => {
        s.status = "signedOut";
        s.user = null;
        s.signingIn = false;
      });
    },

    initialize: async () => {
      await runtime.auth.initialize({
        onAuthenticated: (user) => ensureAuthenticatedUser(user, set, get),
        onSignedOut: (err) => {
          clearDesktopSignInWait();
          set((s) => {
            s.status = "signedOut";
            s.user = null;
            if (err) s.error = err;
          });
        },
        onSessionRevoked: () => {
          get().handleSessionRevoked();
        },
        onAuthError: (msg) => {
          clearDesktopSignInWait();
          set((s) => {
            s.signingIn = false;
            if (s.status !== "signedIn") {
              s.status = "signedOut";
              s.user = null;
            }
            s.error = msg;
          });
        },
      });
    },

    signInWithGoogle: async () => {
      if (get().signingIn) return;
      clearDesktopSignInWait();
      set((s) => {
        s.signingIn = true;
        s.manualSignOut = false;
        s.error = null;
      });
      try {
        await runtime.auth.signInWithGoogle();
        if (runtime.kind === "desktop" && typeof window !== "undefined") {
          let focusGrace: number | undefined;
          const resetIfStillPending = () => {
            clearDesktopSignInWait();
            set((s) => {
              if (s.status !== "signedIn") s.signingIn = false;
            });
          };
          const onFocus = () => {
            window.clearTimeout(focusGrace);
            focusGrace = window.setTimeout(resetIfStillPending, 1500);
          };
          const timeoutId = window.setTimeout(resetIfStillPending, 90_000);
          window.addEventListener("focus", onFocus);
          cleanupDesktopSignInWait = () => {
            window.clearTimeout(focusGrace);
            window.clearTimeout(timeoutId);
            window.removeEventListener("focus", onFocus);
          };
        }
      } catch (e) {
        clearDesktopSignInWait();
        set((s) => {
          s.signingIn = false;
          s.error = errorMessage(e);
        });
      }
    },

    signOut: async () => {
      clearDesktopSignInWait();
      await runtime.auth.signOut();
      setSentryUser(null);
      resetAllUserStores();
      set((s) => {
        s.status = "signedOut";
        s.user = null;
        s.signingIn = false;
        s.manualSignOut = true;
        s.error = null;
      });
    },
  })),
);
