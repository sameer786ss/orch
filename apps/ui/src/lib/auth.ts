import type { AuthUserDto } from "@orch/api-client";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { registerAuthResetHandler, runAuthResetHandlers } from "./authReset";
import { registerWebPush } from "./push";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import * as Sentry from "@sentry/react";
import { api, errorMessage } from "./transport";
import { toUserDisplay, type UserDisplay } from "./utils";

export { registerAuthResetHandler };

export type AuthStatus = "loading" | "signedOut" | "signedIn";

let authEpoch = 0;
let inflightFinalize: { userId: string; epoch: number; promise: Promise<void> } | null = null;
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
  epoch: number,
  set: (fn: (state: AuthState) => void) => void,
): Promise<void> {
  const { data, error } = await api.GET("/v1/bootstrap");
  if (epoch !== authEpoch) return;
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to bootstrap account"));
  }
  queryClient.setQueryData(queryKeys.bootstrap, data);
  queryClient.setQueryData(queryKeys.threads, data.threads);
  queryClient.setQueryData(queryKeys.workspaces, data.workspaces);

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
  Sentry.setUser({
    id: display.id,
    email: display.email ?? undefined,
    username: display.displayName,
  });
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
  if (
    inflightFinalize &&
    inflightFinalize.userId === user.id &&
    inflightFinalize.epoch === authEpoch
  ) {
    return inflightFinalize.promise;
  }
  const epoch = ++authEpoch;
  const promise = finalizeAuthenticatedUser(user, epoch, set).finally(() => {
    if (inflightFinalize?.promise === promise) {
      inflightFinalize = null;
    }
  });
  inflightFinalize = { userId: user.id, epoch, promise };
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
      authEpoch += 1;
      inflightFinalize = null;
      clearDesktopSignInWait();
      Sentry.setUser(null);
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
          const resetIfStillPending = () => {
            clearDesktopSignInWait();
            set((s) => {
              if (s.status !== "signedIn") s.signingIn = false;
            });
          };
          const timeoutId = window.setTimeout(resetIfStillPending, 90_000);
          cleanupDesktopSignInWait = () => {
            window.clearTimeout(timeoutId);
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
      authEpoch += 1;
      inflightFinalize = null;
      clearDesktopSignInWait();
      await runtime.auth.signOut();
      Sentry.setUser(null);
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
