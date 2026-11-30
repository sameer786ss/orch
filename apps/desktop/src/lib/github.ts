import { openUrl } from "@tauri-apps/plugin-opener";
import { create } from "zustand";
import * as api from "./api";
import type { GithubAccountDto } from "./generated";
import { useWorkspaceStore } from "./workspace";

interface GithubState {
  account: GithubAccountDto | null;
  loaded: boolean;
  connecting: boolean;
  disconnecting: boolean;
  error: string | null;
}

interface GithubActions {
  hydrate: (account: GithubAccountDto | null) => void;
  refresh: () => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  finishConnect: (error?: string | null) => Promise<void>;
  cancelConnect: () => void;
  clearError: () => void;
  reset: () => void;
}

let refreshSeq = 0;

export const useGithubStore = create<GithubState & GithubActions>()((set, get) => ({
  account: null,
  loaded: false,
  connecting: false,
  disconnecting: false,
  error: null,

  hydrate: (account) => {
    refreshSeq += 1;
    set({ account, loaded: true, error: null });
  },

  refresh: async () => {
    const seq = ++refreshSeq;
    try {
      const account = await api.getGithubAccount();
      if (seq !== refreshSeq) return;
      set({ account, loaded: true, connecting: false });
    } catch (e) {
      if (seq !== refreshSeq) return;
      set({ loaded: true, error: api.errorMessage(e) });
    }
  },

  connect: async () => {
    if (get().connecting) return;
    set({ connecting: true, error: null });
    try {
      const url = await api.getGithubConnectUrl();
      await openUrl(url);
    } catch (e) {
      set({ connecting: false, error: api.errorMessage(e) });
    }
  },

  disconnect: async () => {
    if (get().disconnecting) return;
    set({ disconnecting: true, error: null });
    try {
      await api.disconnectGithubAccount();
      set({ disconnecting: false });
      await Promise.all([
        get().refresh(),
        useWorkspaceStore.getState().syncCloudProjects().catch(() => undefined),
      ]);
    } catch (e) {
      set({ disconnecting: false, error: api.errorMessage(e) });
    }
  },

  finishConnect: async (error?: string | null) => {
    set({ connecting: false, error: error || null });
    await Promise.all([
      get().refresh(),
      useWorkspaceStore.getState().syncCloudProjects().catch(() => undefined),
    ]);
  },

  cancelConnect: () => {
    set({ connecting: false });
  },

  clearError: () => set({ error: null }),

  reset: () => {
    refreshSeq += 1;
    set({ account: null, loaded: false, connecting: false, disconnecting: false, error: null });
  },
}));
