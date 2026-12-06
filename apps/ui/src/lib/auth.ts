import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useArtifactsStore } from "./artifacts";
import { useConnectorsStore } from "./connectors";
import { IS_WEB } from "./env";
import { native, type UserDisplay } from "./native";
import { setSentryUser } from "./sentry";
import { useChatStore } from "./store";
import { cloudApi, errorMessage } from "./transport";
import { useWorkspaceStore } from "./workspaces";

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

function clearWorkspaceState() {
  useChatStore.getState().reset();
  useConnectorsStore.getState().reset();
  useArtifactsStore.getState().reset();
  useWorkspaceStore.getState().reset();
}

function applySignedOut(s: AuthState, error: string | null) {
  setSentryUser(null);
  s.status = "signedOut";
  s.user = null;
  s.signingIn = false;
  s.error = error;
}

async function bootstrapWorkspace() {
  const { data } = await cloudApi.GET("/bootstrap").catch(() => ({ data: null }));
  if (data) useChatStore.getState().hydrateBootstrap(data);
  await useWorkspaceStore.getState().initialize(data?.projects ?? null);
}

export const useAuthStore = create(
  immer<AuthState & AuthActions>((set, get) => {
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
            unlistenAuthChanged = await native.onAuthChanged((payload) => {
              authChangeVersion += 1;
              cancelTimeout();
              if (payload.user) {
                clearWorkspaceState();
                setSentryUser(payload.user.id);
                set((s) => {
                  s.status = "signedIn";
                  s.user = payload.user;
                  s.error = null;
                  s.signingIn = false;
                });
                void bootstrapWorkspace();
                return;
              }
              clearWorkspaceState();
              set((s) => applySignedOut(s, payload.error));
            });
          }

          if (!unlistenAuthError) {
            unlistenAuthError = await native.onAuthError((payload) => {
              cancelTimeout();
              set((s) => {
                s.signingIn = false;
                s.error = payload.error || "Sign-in could not be completed. Please try again.";
              });
            });
          }

          if (IS_WEB && !pageShowBound) {
            pageShowBound = true;
            window.addEventListener("pageshow", () => {
              if (get().signingIn) {
                cancelTimeout();
                set((s) => {
                  s.signingIn = false;
                });
              }
            });
          }

          const user = await native.getAuthUser();
          if (authChangeVersion !== initialAuthVersion) {
            set((s) => {
              s.initialized = true;
            });
            return;
          }

          if (user) {
            setSentryUser(user.id);
            set((s) => {
              s.status = "signedIn";
              s.user = user;
              s.error = null;
              s.initialized = true;
            });
            void bootstrapWorkspace();
          } else {
            set((s) => {
              applySignedOut(s, null);
              s.initialized = true;
            });
          }
        } catch (e) {
          set((s) => {
            applySignedOut(s, errorMessage(e));
            s.initialized = true;
          });
        } finally {
          initializing = false;
        }
      },

      signInWithGoogle: async () => {
        set((s) => {
          s.signingIn = true;
          s.error = null;
        });
        cancelTimeout();
        signInTimeoutId = setTimeout(() => {
          if (get().signingIn) {
            set((s) => {
              s.signingIn = false;
              s.error = "Sign-in timed out before completing. Please try again.";
            });
          }
        }, SIGN_IN_TIMEOUT_MS);
        try {
          await native.signInWithGoogle();
        } catch (e) {
          cancelTimeout();
          set((s) => {
            s.signingIn = false;
            s.error = errorMessage(e);
          });
        }
      },

      signOut: async () => {
        cancelTimeout();
        await native.signOutAuth();
        clearWorkspaceState();
        set((s) => applySignedOut(s, null));
      },

      dismissError: () =>
        set((s) => {
          s.error = null;
        }),
    };
  }),
);
