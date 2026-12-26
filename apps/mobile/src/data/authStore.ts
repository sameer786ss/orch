import { create } from 'zustand';
import * as Crypto from 'expo-crypto';
import * as Sentry from '@sentry/react-native';
import {
  getAuth,
  getIdToken,
  onAuthStateChanged,
  signInWithCustomToken,
  signOut as firebaseSignOut,
  type User,
} from '@react-native-firebase/auth';
import type { AuthUserDto } from '@orch/api-client';
import {
  buildAuthAuthorizeUrl,
  getClientConstants,
  parseAuthCallbackUrl,
} from '@orch/api-client/pure';
import { OrchNative } from '../native/OrchNative';
import { OrchHttpError, orchApi, setApiTokenProvider } from './apiClient';
import { OrchPreferences } from './preferences';

const ANDROID_CALLBACK_PATH = '/auth/android-callback';
const COMPOSIO_CALLBACK_PATH = '/oauth/composio';

function getWebAppOrigin(): string {
  return getClientConstants().defaultWebAppUrl.replace(/\/+$/, '');
}

function getWebAppHost(): string {
  try {
    return new URL(getWebAppOrigin()).host;
  } catch {
    return 'orch.live';
  }
}

export interface AuthState {
  loading: boolean;
  signingIn: boolean;
  user: User | null;
  profile: AuthUserDto | null;
  error: string | null;
  initialized: boolean;
  init(): () => void;
  signIn(): Promise<void>;
  openComposioConnect(redirectUrl: string): Promise<'success' | 'cancel' | 'error'>;
  getFreshToken(forceRefresh?: boolean): Promise<string | null>;
  refreshProfile(): Promise<void>;
  handleSessionRevoked(): Promise<void>;
  signOut(): Promise<void>;
  clearError(): void;
}

function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomBase64Url(byteLength: number): string {
  const bytes = Crypto.getRandomBytes(byteLength);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return toBase64Url(globalThis.btoa(binary));
}

async function generatePkcePair() {
  const codeVerifier = randomBase64Url(32);
  const state = randomBase64Url(18);
  const digestB64 = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    codeVerifier,
    { encoding: Crypto.CryptoEncoding.BASE64 },
  );
  return { codeVerifier, state, codeChallenge: toBase64Url(digestB64) };
}

let inflightProfileUid: string | null = null;
let inflightProfilePromise: Promise<void> | null = null;
let inflightRevoke: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set, get) => ({
  loading: true,
  signingIn: false,
  user: null,
  profile: null,
  error: null,
  initialized: false,

  init() {
    if (get().initialized) return () => {};
    set({ initialized: true });

    setApiTokenProvider((forceRefresh = false) => get().getFreshToken(forceRefresh));

    const auth = getAuth();
    const unsub = onAuthStateChanged(auth, (fbUser) => {
      set({ user: fbUser, loading: false });
      if (fbUser) {
        Sentry.setUser({
          id: fbUser.uid,
          email: fbUser.email ?? undefined,
          username: fbUser.displayName ?? undefined,
        });
        void get().refreshProfile();
      } else {
        Sentry.setUser(null);
        set({ profile: null });
      }
    });

    return () => {
      unsub();
    };
  },

  async getFreshToken(forceRefresh = false): Promise<string | null> {
    const auth = getAuth();
    const current = auth.currentUser ?? get().user;
    if (!current) return null;
    try {
      return await getIdToken(current, forceRefresh);
    } catch {
      return null;
    }
  },

  async refreshProfile(): Promise<void> {
    const currentUid = (getAuth().currentUser ?? get().user)?.uid;
    if (!currentUid) return;
    if (inflightProfilePromise && inflightProfileUid === currentUid) {
      return inflightProfilePromise;
    }
    inflightProfileUid = currentUid;
    inflightProfilePromise = (async () => {
      try {
        const me = await orchApi.getMe();
        if ((getAuth().currentUser ?? get().user)?.uid === currentUid) {
          set({ profile: me });
          Sentry.setUser({
            id: me.id,
            email: me.email ?? undefined,
            username: me.displayName ?? undefined,
          });
        }
      } catch (err) {
        if (err instanceof OrchHttpError && err.status === 401) {
          await get().handleSessionRevoked();
        }
      } finally {
        if (inflightProfileUid === currentUid) {
          inflightProfileUid = null;
          inflightProfilePromise = null;
        }
      }
    })();
    return inflightProfilePromise;
  },

  async signIn(): Promise<void> {
    if (get().signingIn) return;
    set({ signingIn: true, error: null });

    try {
      const { codeVerifier, state, codeChallenge } = await generatePkcePair();
      await OrchPreferences.savePendingPkce(codeVerifier, state);

      const webOrigin = getWebAppOrigin();
      const callbackHost = getWebAppHost();
      const redirectUri = `${webOrigin}${ANDROID_CALLBACK_PATH}`;
      const url = buildAuthAuthorizeUrl({
        webAppUrl: webOrigin,
        redirectUri,
        challenge: codeChallenge,
        state,
        platform: 'android',
      });
      const result = await OrchNative.openAuthTab(
        url,
        callbackHost,
        ANDROID_CALLBACK_PATH,
      );

      if (result.type === 'cancel' || !result.url) {
        await OrchPreferences.clearPendingPkce();
        set({ signingIn: false });
        return;
      }

      const callbackParsedUrl = new URL(result.url);
      const errParam = callbackParsedUrl.searchParams.get('error');
      const errDesc = callbackParsedUrl.searchParams.get('error_description');
      if (errParam) {
        await OrchPreferences.clearPendingPkce();
        set({ signingIn: false, error: errDesc || errParam });
        return;
      }

      const parsed = parseAuthCallbackUrl(result.url);
      const pending = await OrchPreferences.takePendingPkce(parsed.state);
      if (!pending) {
        set({ signingIn: false, error: 'Sign-in session expired. Try again.' });
        return;
      }

      const exchanged = await orchApi.exchangeAuthCode(
        parsed.code,
        pending.codeVerifier,
      );
      const cred = await signInWithCustomToken(getAuth(), exchanged.customToken);
      await getIdToken(cred.user, true);
      set({
        user: cred.user,
        profile: exchanged.user,
        signingIn: false,
        loading: false,
        error: null,
      });
    } catch (err) {
      await OrchPreferences.clearPendingPkce();
      set({
        signingIn: false,
        error: err instanceof Error ? err.message : 'Sign-in failed.',
      });
    }
  },

  async openComposioConnect(redirectUrl: string): Promise<'success' | 'cancel' | 'error'> {
    try {
      const result = await OrchNative.openAuthTab(
        redirectUrl,
        getWebAppHost(),
        COMPOSIO_CALLBACK_PATH,
      );
      if (result.type === 'cancel') return 'cancel';
      if (result.url) {
        const parsed = new URL(result.url);
        const status = parsed.searchParams.get('status');
        if (parsed.searchParams.get('error') || status === 'error') return 'error';
        if (status === 'cancelled') return 'cancel';
      }
      return 'success';
    } catch {
      return 'error';
    }
  },

  async handleSessionRevoked(): Promise<void> {
    if (inflightRevoke) return inflightRevoke;
    inflightRevoke = (async () => {
      await OrchPreferences.clearPendingPkce();
      try {
        await firebaseSignOut(getAuth());
      } catch {
        // Ignore Firebase signOut error on revoked token
      }
      Sentry.setUser(null);
      set({
        user: null,
        profile: null,
        signingIn: false,
        error: 'Your session expired. Sign in again.',
      });
    })().finally(() => {
      inflightRevoke = null;
    });
    return inflightRevoke;
  },

  async signOut(): Promise<void> {
    await OrchPreferences.clearPendingPkce();
    try {
      await firebaseSignOut(getAuth());
    } catch {
      // Ignore Firebase signOut error on invalid token
    }
    Sentry.setUser(null);
    set({ user: null, profile: null, error: null });
  },

  clearError() {
    set({ error: null });
  },
}));
