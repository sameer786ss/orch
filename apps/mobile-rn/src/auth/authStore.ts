import {
  getAuth,
  onAuthStateChanged,
  signInWithCustomToken,
  signOut as firebaseSignOut,
  type FirebaseAuthTypes,
} from "@react-native-firebase/auth";
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { api, errorMessage } from "../api/client";
import { ENV } from "../config/env";
import { queryClient } from "../state/queryClient";
import { preferences, type PendingPkce } from "../storage/preferences";
import { addSentryBreadcrumb, captureSentryError, captureSentryMessage, setSentryUser } from "../telemetry/sentry";
import { runAuthResetHandlers } from "./authReset";

export interface AuthUser {
  id: string;
  email: string | null;
  displayName: string | null;
  photoUrl: string | null;
  initial: string;
}

export type AuthStatus = "loading" | "signedOut" | "signedIn";

interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  signingIn: boolean;
  error: string | null;
}

interface AuthActions {
  initialize: () => () => void;
  signInWithGoogle: () => Promise<void>;
  handleCallbackUrl: (rawUrl: string) => Promise<void>;
  signOut: (errorMsg?: string | null) => Promise<void>;
  clearError: () => void;
}

const CALLBACK_PATH = "/auth/android-callback";

function callbackRedirectUri(): string {
  return `${ENV.webBaseUrl}${CALLBACK_PATH}`;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromFirebaseUser(fb: FirebaseAuthTypes.User): AuthUser {
  const displayName = fb.displayName?.trim() || null;
  const email = fb.email?.trim() || null;
  const photoUrl = fb.photoURL?.trim() || null;
  const label = displayName || email?.split("@")[0] || "You";
  const initial = (label[0] || email?.[0] || "?").toUpperCase();
  return {
    id: fb.uid,
    email,
    displayName,
    photoUrl,
    initial,
  };
}

function resetUserSessionState(): void {
  queryClient.clear();
  runAuthResetHandlers();
}

let inMemoryPkce: PendingPkce | null = null;
let authEpoch = 0;
let lastHandledCallbackCode: string | null = null;

export const useAuthStore = create(
  immer<AuthState & AuthActions>((set, get) => ({
    status: "loading",
    user: null,
    signingIn: false,
    error: null,

    initialize: () => {
      const auth = getAuth();
      const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
        if (!fbUser) {
          setSentryUser(null);
          set((s) => {
            s.status = "signedOut";
            s.user = null;
          });
          return;
        }

        const mapped = fromFirebaseUser(fbUser);
        setSentryUser(mapped.id);
        set((s) => {
          s.status = "signedIn";
          s.user = mapped;
          s.signingIn = false;
          s.error = null;
        });

        try {
          const { data } = await api.GET("/v1/auth/me");
          if (data && data.id === fbUser.uid) {
            const name = data.displayName?.trim() || mapped.displayName;
            const email = data.email?.trim() || mapped.email;
            const photoUrl = data.photoUrl?.trim() || mapped.photoUrl;
            const label = name || email?.split("@")[0] || "You";
            set((s) => {
              if (s.user?.id === data.id) {
                s.user = {
                  id: data.id,
                  email,
                  displayName: name,
                  photoUrl,
                  initial: (label[0] || "?").toUpperCase(),
                };
              }
            });
          }
        } catch (err) {
          captureSentryError(err, { area: "auth", action: "sync_profile" });
        }
      });

      return unsubscribe;
    },

    signInWithGoogle: async () => {
      if (get().signingIn) return;
      const epoch = ++authEpoch;
      set((s) => {
        s.signingIn = true;
        s.error = null;
      });

      try {
        addSentryBreadcrumb("auth", "Starting mobile OAuth sign-in");
        const verifierBytes = await Crypto.getRandomBytesAsync(32);
        const stateBytes = await Crypto.getRandomBytesAsync(16);
        const codeVerifier = toBase64Url(verifierBytes);
        const state = toBase64Url(stateBytes);
        const digestBuf = await Crypto.digest(
          Crypto.CryptoDigestAlgorithm.SHA256,
          new TextEncoder().encode(codeVerifier),
        );
        const codeChallenge = toBase64Url(new Uint8Array(digestBuf));

        if (authEpoch !== epoch) return;
        inMemoryPkce = { codeVerifier, state };
        preferences.setPendingPkce(codeVerifier, state);

        const redirectUri = callbackRedirectUri();
        const url = new URL(`${ENV.webBaseUrl}/signin`);
        url.searchParams.set("platform", "android");
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("code_challenge", codeChallenge);
        url.searchParams.set("state", state);

        const result = await WebBrowser.openAuthSessionAsync(url.toString(), redirectUri);
        if (authEpoch !== epoch) return;

        if (result.type === "success" && result.url) {
          await get().handleCallbackUrl(result.url);
        } else if (result.type === "cancel" || result.type === "dismiss") {
          inMemoryPkce = null;
          preferences.clearPendingPkce();
          set((s) => {
            s.signingIn = false;
          });
        } else {
          inMemoryPkce = null;
          preferences.clearPendingPkce();
          set((s) => {
            s.signingIn = false;
            s.error = "Sign-in verification failed. Please try again.";
          });
        }
      } catch (err) {
        if (authEpoch !== epoch) return;
        inMemoryPkce = null;
        preferences.clearPendingPkce();
        captureSentryError(err, { area: "auth", action: "start_sign_in" });
        set((s) => {
          s.signingIn = false;
          s.error = errorMessage(err);
        });
      }
    },

    handleCallbackUrl: async (rawUrl: string) => {
      try {
        const checkUrl = new URL(rawUrl);
        const incomingCode = checkUrl.searchParams.get("code");
        if (incomingCode && incomingCode === lastHandledCallbackCode) {
          return;
        }
        if (incomingCode) {
          lastHandledCallbackCode = incomingCode;
        }
      } catch {
        // Handled below
      }

      const epoch = ++authEpoch;
      set((s) => {
        s.signingIn = true;
        s.error = null;
      });

      const attempt = inMemoryPkce ?? preferences.consumePendingPkce();
      inMemoryPkce = null;
      preferences.clearPendingPkce();

      try {
        const parsed = new URL(rawUrl);
        const err =
          parsed.searchParams.get("error_description") ?? parsed.searchParams.get("error");
        const code = parsed.searchParams.get("code");
        const state = parsed.searchParams.get("state");

        if (!attempt || !state || state !== attempt.state) {
          captureSentryMessage("Mobile sign-in PKCE verification failed", {
            area: "auth",
            action: "callback_pkce_mismatch",
          });
          set((s) => {
            s.signingIn = false;
            s.error = "Sign-in verification failed. Please try again.";
          });
          return;
        }

        if (err) {
          set((s) => {
            s.signingIn = false;
            s.error = err;
          });
          return;
        }

        if (!code) {
          set((s) => {
            s.signingIn = false;
            s.error = "Sign-in response was missing callback parameters.";
          });
          return;
        }

        const { data, error } = await api.POST("/v1/auth/exchange", {
          body: { code, codeVerifier: attempt.codeVerifier },
        });
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to exchange sign-in code"));
        }

        const auth = getAuth();
        const cred = await signInWithCustomToken(auth, data.customToken);
        await cred.user.getIdToken(true);

        if (authEpoch !== epoch) {
          await firebaseSignOut(auth);
          return;
        }

        resetUserSessionState();
        const name = data.user.displayName?.trim() || cred.user.displayName?.trim() || null;
        const email = data.user.email?.trim() || cred.user.email?.trim() || null;
        const photoUrl = data.user.photoUrl?.trim() || cred.user.photoURL?.trim() || null;
        const label = name || email?.split("@")[0] || "You";
        const authUser: AuthUser = {
          id: data.user.id,
          email,
          displayName: name,
          photoUrl,
          initial: (label[0] || "?").toUpperCase(),
        };

        setSentryUser(authUser.id);
        set((s) => {
          s.status = "signedIn";
          s.user = authUser;
          s.signingIn = false;
          s.error = null;
        });
      } catch (err) {
        if (authEpoch !== epoch) return;
        captureSentryError(err, { area: "auth", action: "exchange_auth" });
        set((s) => {
          s.signingIn = false;
          s.error = errorMessage(err);
        });
      }
    },

    signOut: async (errorMsg = null) => {
      authEpoch += 1;
      inMemoryPkce = null;
      preferences.clearPendingPkce();
      try {
        await firebaseSignOut(getAuth());
      } catch (err) {
        captureSentryError(err, { area: "auth", action: "sign_out" });
      }
      setSentryUser(null);
      resetUserSessionState();
      set((s) => {
        s.status = "signedOut";
        s.user = null;
        s.signingIn = false;
        s.error = errorMsg ?? null;
      });
    },

    clearError: () => {
      set((s) => {
        s.error = null;
      });
    },
  })),
);
