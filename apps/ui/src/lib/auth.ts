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

function resetAllUserStores(): void {
  queryClient.clear();
  runAuthResetHandlers();
}

interface AuthState {
  status: AuthStatus;
  user: UserDisplay | null;
  signingIn: boolean;
  error: string | null;
}

interface AuthActions {
  initialize: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  handleSessionRevoked: () => void;
  getAccessToken: () => Promise<string | null>;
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

  if (runtime.kind === "web" && data.vapidPublicKey) {
    void registerWebPush(data.vapidPublicKey);
  }

  const display = toUserDisplay(user);
  setSentryUser(display.id);
  set((s) => {
    s.status = "signedIn";
    s.user = display;
    s.signingIn = false;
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

    handleSessionRevoked: () => {
      runtime.auth.clearCachedSession();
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
          set((s) => {
            s.signingIn = false;
            if (s.status !== "signedIn") {
              s.status = "signedOut";
              s.user = null;
            }
            s.error = msg;
          });
        },
        onSignInCancelled: () => {
          set((s) => {
            s.signingIn = false;
          });
        },
      });
    },

    signInWithGoogle: async () => {
      if (get().signingIn) return;
      set((s) => {
        s.signingIn = true;
        s.error = null;
      });
      try {
        await runtime.auth.signInWithGoogle();
        if (runtime.kind === "desktop") {
          set((s) => {
            s.signingIn = false;
          });
        }
      } catch (e) {
        set((s) => {
          s.signingIn = false;
          s.error = errorMessage(e);
        });
      }
    },

    signOut: async () => {
      await runtime.auth.signOut();
      setSentryUser(null);
      resetAllUserStores();
      set((s) => {
        s.status = "signedOut";
        s.user = null;
        s.signingIn = false;
        s.error = null;
      });
    },

    getAccessToken: () => runtime.auth.getAccessToken(),
  })),
);
