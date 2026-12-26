import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ThemeMode } from '../theme/theme';

const KEY_THEME_MODE = 'theme_mode';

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
};
