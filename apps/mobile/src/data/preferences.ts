import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ThemeMode } from '../theme/theme';

const KEY_THEME_MODE = 'theme_mode';
const KEY_PKCE_VERIFIER = 'pkce_code_verifier';
const KEY_PKCE_STATE = 'pkce_state';
const KEY_PKCE_CREATED_AT = 'pkce_created_at';
const PKCE_TTL_MS = 10 * 60 * 1000;

export interface PendingPkce {
  codeVerifier: string;
  state: string;
}

export const OrchPreferences = {
  async getThemeMode(): Promise<ThemeMode> {
    const raw = await AsyncStorage.getItem(KEY_THEME_MODE);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
    return 'system';
  },

  async setThemeMode(mode: ThemeMode): Promise<void> {
    await AsyncStorage.setItem(KEY_THEME_MODE, mode);
  },

  async getDefaultModel(uid: string): Promise<string | null> {
    if (!uid) return null;
    const raw = await AsyncStorage.getItem(`default_model:${uid}`);
    return raw?.trim() || null;
  },

  async setDefaultModel(uid: string, model: string | null): Promise<void> {
    if (!uid) return;
    if (model && model.trim()) {
      await AsyncStorage.setItem(`default_model:${uid}`, model.trim());
    } else {
      await AsyncStorage.removeItem(`default_model:${uid}`);
    }
  },

  async getThinkingEffort(uid: string): Promise<string | null> {
    if (!uid) return null;
    const raw = await AsyncStorage.getItem(`thinking_effort:${uid}`);
    return raw?.trim() || null;
  },

  async setThinkingEffort(uid: string, effort: string | null): Promise<void> {
    if (!uid) return;
    if (effort && effort.trim()) {
      await AsyncStorage.setItem(`thinking_effort:${uid}`, effort.trim());
    } else {
      await AsyncStorage.removeItem(`thinking_effort:${uid}`);
    }
  },

  async getActiveWorkspaceUri(uid: string): Promise<string | null> {
    if (!uid) return null;
    const raw = await AsyncStorage.getItem(`active_workspace_uri:${uid}`);
    return raw?.trim() || null;
  },

  async setActiveWorkspaceUri(uid: string, uri: string | null): Promise<void> {
    if (!uid) return;
    if (uri && uri.trim()) {
      await AsyncStorage.setItem(`active_workspace_uri:${uid}`, uri.trim());
    } else {
      await AsyncStorage.removeItem(`active_workspace_uri:${uid}`);
    }
  },

  async savePendingPkce(codeVerifier: string, state: string): Promise<void> {
    await AsyncStorage.multiSet([
      [KEY_PKCE_VERIFIER, codeVerifier],
      [KEY_PKCE_STATE, state],
      [KEY_PKCE_CREATED_AT, String(Date.now())],
    ]);
  },

  async takePendingPkce(expectedState: string): Promise<PendingPkce | null> {
    const entries = await AsyncStorage.multiGet([
      KEY_PKCE_VERIFIER,
      KEY_PKCE_STATE,
      KEY_PKCE_CREATED_AT,
    ]);
    const map = Object.fromEntries(entries);
    const verifier = map[KEY_PKCE_VERIFIER]?.trim() || '';
    const state = map[KEY_PKCE_STATE]?.trim() || '';
    const createdAt = Number.parseInt(map[KEY_PKCE_CREATED_AT] || '0', 10);
    await AsyncStorage.multiRemove([KEY_PKCE_VERIFIER, KEY_PKCE_STATE, KEY_PKCE_CREATED_AT]);
    if (!verifier || !state || state !== expectedState) return null;
    if (!Number.isFinite(createdAt) || Date.now() - createdAt > PKCE_TTL_MS) return null;
    return { codeVerifier: verifier, state };
  },

  async clearPendingPkce(): Promise<void> {
    await AsyncStorage.multiRemove([KEY_PKCE_VERIFIER, KEY_PKCE_STATE, KEY_PKCE_CREATED_AT]);
  },
};
