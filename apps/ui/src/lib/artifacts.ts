import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import type { DocumentArtifactKind } from "./native";
import { newId } from "./transport";
import { getExt, toRelativeWorkspacePath } from "./utils";
import { useWorkspaceStore } from "./workspaces";

function normalizeWorkspacePath(path: string): string {
  const current = useWorkspaceStore.getState().current;
  return toRelativeWorkspacePath(path, current?.path, current?.repoDir);
}

export type ArtifactKind = "file" | "terminal" | DocumentArtifactKind;

function resolveArtifactKind(path: string): ArtifactKind {
  const ext = getExt(path);
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "xlsx" || ext === "csv") return "xlsx";
  if (ext === "pptx") return "pptx";
  return "file";
}

export interface ArtifactTab {
  id: string;
  kind: ArtifactKind;
  path?: string;
  label?: string;
  preview?: boolean;
}

interface ArtifactsState {
  tabs: ArtifactTab[];
  activeId: string | null;
  panelOpen: boolean;
  maximized: boolean;
  treeVersion: number;
  fileVersions: Record<string, number>;
}

interface ArtifactsActions {
  openFile: (path: string) => void;
  openTerminal: () => void;
  fileWritten: (path: string) => void;
  bumpTreeVersion: () => void;
  dropWorkspaceTabs: () => void;
  closeTab: (id: string) => void;
  setActive: (id: string) => void;
  setPanelOpen: (open: boolean) => void;
  toggleMaximized: () => void;
  reset: () => void;
}

const INITIAL_STATE: ArtifactsState = {
  tabs: [],
  activeId: null,
  panelOpen: false,
  maximized: false,
  treeVersion: 0,
  fileVersions: {},
};

export function activeTabId(state: ArtifactsState): string | null {
  if (state.activeId && state.tabs.some((t) => t.id === state.activeId)) return state.activeId;
  return state.tabs[0]?.id ?? null;
}

export const useArtifactsStore = create(
  immer<ArtifactsState & ArtifactsActions>((set) => ({
    ...INITIAL_STATE,

    openFile: (rawPath: string) => {
      const path = normalizeWorkspacePath(rawPath);
      const kind = resolveArtifactKind(path);
      set((s) => {
        const existing = s.tabs.find((t) => t.kind === kind && t.path === path);
        if (existing) {
          existing.preview = false;
          s.activeId = existing.id;
          s.panelOpen = true;
          return;
        }
        const tab: ArtifactTab = { id: newId(), kind, path };
        s.tabs.push(tab);
        s.activeId = tab.id;
        s.panelOpen = true;
      });
    },

    openTerminal: () => {
      set((s) => {
        const tab: ArtifactTab = { id: newId(), kind: "terminal", label: "Terminal" };
        s.tabs.push(tab);
        s.activeId = tab.id;
        s.panelOpen = true;
      });
    },

    fileWritten: (rawPath: string) => {
      const path = normalizeWorkspacePath(rawPath);
      set((s) => {
        s.treeVersion += 1;
        s.fileVersions[path] = (s.fileVersions[path] ?? 0) + 1;
      });
    },

    bumpTreeVersion: () => {
      set((s) => {
        s.treeVersion += 1;
      });
    },

    dropWorkspaceTabs: () => {
      set((s) => {
        s.tabs = [];
        s.activeId = null;
        s.panelOpen = false;
        s.maximized = false;
        s.treeVersion += 1;
        s.fileVersions = {};
      });
    },

    closeTab: (id: string) => {
      set((s) => {
        const idx = s.tabs.findIndex((t) => t.id === id);
        if (idx === -1) return;
        s.tabs.splice(idx, 1);
        if (s.activeId === id) {
          const next = s.tabs[Math.min(idx, s.tabs.length - 1)];
          s.activeId = next ? next.id : null;
        }
        if (s.tabs.length === 0) {
          s.panelOpen = false;
          s.maximized = false;
        }
      });
    },

    setActive: (id: string) => {
      set((s) => {
        s.activeId = id;
        s.panelOpen = true;
      });
    },

    setPanelOpen: (open: boolean) => {
      set((s) => {
        s.panelOpen = open;
        if (!open) s.maximized = false;
      });
    },

    toggleMaximized: () => {
      set((s) => {
        s.maximized = !s.maximized;
      });
    },

    reset: () => {
      set((s) => {
        Object.assign(s, INITIAL_STATE);
      });
    },
  })),
);
