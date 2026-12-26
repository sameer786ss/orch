import { create } from 'zustand';
import * as Crypto from 'expo-crypto';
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
import { ApiHttpError, orchApi, setApiTokenProvider } from './apiClient';
import { OrchPreferences } from './preferences';

const ANDROID_CALLBACK_HOST = 'orch.live';
const ANDROID_CALLBACK_PATH = '/auth/android-callback';
const ANDROID_REDIRECT_URI = `https://${ANDROID_CALLBACK_HOST}${ANDROID_CALLBACK_PATH}`;
const COMPOSIO_CALLBACK_HOST = 'orch.live';
const COMPOSIO_CALLBACK_PATH = '/oauth/composio';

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
  signOut(): Promise<void>;
  deleteAccount(): Promise<void>;
  clearError(): void;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0;
    const triplet = (a << 16) | (b << 8) | c;
    output += chars[(triplet >> 18) & 0x3f];
    output += chars[(triplet >> 12) & 0x3f];
    output += i + 1 < bytes.length ? chars[(triplet >> 6) & 0x3f] : '';
    output += i + 2 < bytes.length ? chars[triplet & 0x3f] : '';
  }
  return output.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function generatePkcePair() {
  const verifierBytes = Crypto.getRandomBytes(32);
  const stateBytes = Crypto.getRandomBytes(18);
  const codeVerifier = bytesToBase64Url(verifierBytes);
  const state = bytesToBase64Url(stateBytes);
  const digestB64 = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    codeVerifier,
    { encoding: Crypto.CryptoEncoding.BASE64 },
  );
  const codeChallenge = digestB64
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return { codeVerifier, state, codeChallenge };
}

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
        void get().refreshProfile();
      } else {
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
    try {
      const me = await orchApi.getMe();
      set({ profile: me });
    } catch (err) {
      if (err instanceof ApiHttpError && err.status === 401) {
        await get().signOut();
      }
    }
  },

  async signIn(): Promise<void> {
    if (get().signingIn) return;
    set({ signingIn: true, error: null });
    let verifierUsed: string | null = null;

    try {
      const { codeVerifier, state, codeChallenge } = await generatePkcePair();
      verifierUsed = codeVerifier;
      await OrchPreferences.savePendingPkce(codeVerifier, state);

      const url = buildAuthAuthorizeUrl({
        webAppUrl: getClientConstants().defaultWebAppUrl,
        redirectUri: ANDROID_REDIRECT_URI,
        challenge: codeChallenge,
        state,
        platform: 'android',
      });
      const result = await OrchNative.openAuthTab(
        url,
        ANDROID_CALLBACK_HOST,
        ANDROID_CALLBACK_PATH,
      );

      if (result.type === 'cancel' || !result.url) {
        await OrchPreferences.clearPendingPkce();
        await orchApi.abandonAuth(codeVerifier);
        set({ signingIn: false });
        return;
      }

      const callbackParsedUrl = new URL(result.url);
      const errParam = callbackParsedUrl.searchParams.get('error');
      const errDesc = callbackParsedUrl.searchParams.get('error_description');
      if (errParam) {
        await OrchPreferences.clearPendingPkce();
        await orchApi.abandonAuth(codeVerifier);
        set({ signingIn: false, error: errDesc || errParam });
        return;
      }

      const parsed = parseAuthCallbackUrl(result.url);
      const pending = await OrchPreferences.takePendingPkce(parsed.state);
      if (!pending) {
        await orchApi.abandonAuth(codeVerifier);
        set({ signingIn: false, error: 'Sign-in session expired. Try again.' });
        return;
      }

      const exchanged = await orchApi.exchangeAuthCode(
        parsed.code,
        pending.codeVerifier,
      );
      const auth = getAuth();
      const cred = await signInWithCustomToken(auth, exchanged.customToken);
      await getIdToken(cred.user, true);
      set({ user: cred.user, signingIn: false, loading: false, error: null });
      void get().refreshProfile();
    } catch (err) {
      await OrchPreferences.clearPendingPkce();
      if (verifierUsed) {
        await orchApi.abandonAuth(verifierUsed);
      }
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
        COMPOSIO_CALLBACK_HOST,
        COMPOSIO_CALLBACK_PATH,
      );
      if (result.type === 'cancel') return 'cancel';
      if (result.url) {
        const idx = result.url.indexOf('?');
        const query = idx >= 0 ? new URLSearchParams(result.url.slice(idx + 1)) : null;
        if (query?.get('error')) return 'error';
      }
      return 'success';
    } catch {
      return 'error';
    }
  },

  async signOut(): Promise<void> {
    await OrchPreferences.clearPendingPkce();
    try {
      await firebaseSignOut(getAuth());
    } catch {
      // Ignore Firebase signOut error on invalid token
    }
    set({ user: null, profile: null, error: null });
  },

  async deleteAccount(): Promise<void> {
    await orchApi.logoutAccount();
    await get().signOut();
  },

  clearError() {
    set({ error: null });
  },
}));
