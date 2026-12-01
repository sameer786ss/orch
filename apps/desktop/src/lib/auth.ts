import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import * as api from "./api";
import type { UserDisplay } from "./generated";
import { IS_WEB, platform } from "./platform";
import { useArtifactsStore } from "./artifacts";
import { useChatStore } from "./store";
import { useConnectorsStore } from "./connectors";
import { useGithubStore } from "./github";
import { useWorkspaceStore } from "./workspace";

export type AuthStatus = "loading" | "signedOut" | "signedIn";

const SIGN_IN_TIMEOUT_MS = 180_000;

interface AuthState {
  status: AuthStatus;
  user: UserDisplay | null;
  signingIn: boolean;
  error: string | null;
  initialized: boolean;
}

interface AuthActions {
  initialize: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
  dismissError: () => void;
}

type AuthStore = AuthState & AuthActions;

function clearWorkspaceState() {
  useChatStore.getState().reset();
  useConnectorsStore.getState().reset();
  useGithubStore.getState().reset();
  useArtifactsStore.getState().reset();
  useWorkspaceStore.getState().reset();
}

function applySignedOut(s: AuthState, error: string | null) {
  s.status = "signedOut";
  s.user = null;
  s.signingIn = false;
  s.error = error;
}

async function bootstrapWorkspace() {
  const boot = await api.getBootstrap().catch(() => null);
  if (boot) {
    useGithubStore.getState().hydrate(boot.githubAccount);
    useChatStore.getState().hydrateBootstrap(boot);
  }
  await useWorkspaceStore.getState().initialize(boot?.projects ?? null);
}

export const useAuthStore = create(
  immer<AuthStore>((set, get) => {
    let initializing = false;
    let signInTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let unlistenAuthChanged: (() => void) | null = null;
    let unlistenAuthError: (() => void) | null = null;
    let pageShowBound = false;
    let authChangeVersion = 0;

    const cancelTimeout = () => {
      if (signInTimeoutId !== null) {
        clearTimeout(signInTimeoutId);
        signInTimeoutId = null;
      }
    };

    return {
      status: "loading",
      user: null,
      signingIn: false,
      error: null,
      initialized: false,

      initialize: async () => {
        if (initializing || get().initialized) return;
        initializing = true;
        const initialAuthVersion = authChangeVersion;

        try {
          if (!unlistenAuthChanged) {
            unlistenAuthChanged = await platform.onEvent("auth-changed", (payload) => {
              authChangeVersion += 1;
              cancelTimeout();
              const { user, error } = payload;
              if (user) {
                clearWorkspaceState();
                set((s) => {
                  s.status = "signedIn";
                  s.user = user;
                  s.error = null;
                  s.signingIn = false;
                });
                void bootstrapWorkspace();
                return;
              }
              clearWorkspaceState();
              set((s) => applySignedOut(s, error));
            });
          }

          if (!unlistenAuthError) {
            unlistenAuthError = await platform.onEvent("auth-error", (payload) => {
              cancelTimeout();
              set((s) => {
                s.signingIn = false;
                s.error = payload.error;
              });
            });
          }

          if (IS_WEB && !pageShowBound && typeof window !== "undefined") {
            pageShowBound = true;
            window.addEventListener("pageshow", (event) => {
              if (event.persisted && get().signingIn) {
                cancelTimeout();
                set((s) => {
                  s.signingIn = false;
                });
              }
            });
          }

          const user = await api.getAuthUser();
          if (initialAuthVersion !== authChangeVersion) {
            set((s) => { s.initialized = true; });
            return;
          }
          if (user) {
            set((s) => {
              s.status = "signedIn";
              s.user = user;
              s.error = null;
            });
            await bootstrapWorkspace();
          } else {
            clearWorkspaceState();
            set((s) => applySignedOut(s, null));
          }
          set((s) => { s.initialized = true; });
        } catch (e) {
          clearWorkspaceState();
          set((s) => {
            s.initialized = false;
            s.status = "signedOut";
            s.user = null;
            s.error = api.errorMessage(e);
          });
        } finally {
          initializing = false;
        }
      },

      signInWithGoogle: async () => {
        if (get().signingIn) return;
        cancelTimeout();
        signInTimeoutId = setTimeout(() => {
          signInTimeoutId = null;
          set((s) => {
            if (!s.signingIn) return;
            s.signingIn = false;
            s.error = "Sign-in timed out. Please try again.";
          });
        }, SIGN_IN_TIMEOUT_MS);
        set((s) => {
          s.signingIn = true;
          s.error = null;
        });
        try {
          await api.signInWithGoogle();
        } catch (e) {
          cancelTimeout();
          set((s) => {
            s.signingIn = false;
            s.error = api.errorMessage(e);
          });
        }
      },

      signOut: async () => {
        cancelTimeout();
        try {
          await api.signOutAuth();
        } catch (e) {
          set((s) => { s.error = api.errorMessage(e); });
          return;
        }
        clearWorkspaceState();
        set((s) => applySignedOut(s, null));
      },

      dismissError: () => {
        set((s) => { s.error = null; });
      },
    };
  })
);
