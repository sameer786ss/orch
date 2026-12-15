import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { registerAuthResetHandler } from "./authReset";
import { clearMediaUrlCache } from "./images";
import { getActiveWorkspace } from "./projects";
import { queryClient } from "./queryClient";
import { addSentryBreadcrumb } from "./sentry";
import { newId } from "./transport";
import { getBasename, getExt, toRelativeWorkspacePath, type DocumentArtifactKind } from "./utils";

function normalizeWorkspacePath(filePath: string): string {
  const current = getActiveWorkspace();
  return toRelativeWorkspacePath(filePath, current?.path, current?.repoDir);
}

export type ArtifactKind = "file" | "terminal" | DocumentArtifactKind;

function resolveArtifactKind(filePath: string): ArtifactKind {
  const ext = getExt(filePath);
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
}

interface ArtifactsState {
  tabs: ArtifactTab[];
  activeId: string | null;
  panelOpen: boolean;
  maximized: boolean;
  fileVersions: Record<string, number>;
}

interface ArtifactsActions {
  openFile: (path: string) => void;
  openTerminal: () => void;
  fileWritten: (path: string, workspaceUri?: string) => void;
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
  fileVersions: {},
};

export function activeTabId(state: ArtifactsState): string | null {
  if (state.activeId && state.tabs.some((t) => t.id === state.activeId)) {
    return state.activeId;
  }
  return state.tabs[0]?.id ?? null;
}

export const useArtifactsStore = create(
  immer<ArtifactsState & ArtifactsActions>((set) => ({
    ...INITIAL_STATE,

    openFile: (rawPath: string) => {
      const cleanPath = normalizeWorkspacePath(rawPath);
      const kind = resolveArtifactKind(cleanPath);
      const ext = getExt(cleanPath) || "none";
      addSentryBreadcrumb("ui", `open artifact ${kind}`, { ext });
      set((s) => {
        const existing = s.tabs.find(
          (t) => t.kind === kind && t.path === cleanPath,
        );
        if (existing) {
          s.activeId = existing.id;
        } else {
          const id = `${kind}:${cleanPath}`;
          s.tabs.push({
            id,
            kind,
            path: cleanPath,
            label: getBasename(cleanPath),
          });
          s.activeId = id;
        }
        s.panelOpen = true;
      });
    },

    openTerminal: () => {
      addSentryBreadcrumb("ui", "open artifact terminal");
      set((s) => {
        const id = `terminal:${newId()}`;
        s.tabs.push({ id, kind: "terminal", label: "Terminal" });
        s.activeId = id;
        s.panelOpen = true;
      });
    },

    fileWritten: (rawPath: string, workspaceUri?: string) => {
      const cleanPath = normalizeWorkspacePath(rawPath);
      set((s) => {
        s.fileVersions[cleanPath] = (s.fileVersions[cleanPath] ?? 0) + 1;
      });
      if (workspaceUri) {
        void queryClient.invalidateQueries({ queryKey: ["files", workspaceUri] });
      }
    },

    dropWorkspaceTabs: () => {
      clearMediaUrlCache();
      set((s) => {
        s.tabs = [];
        s.activeId = null;
        s.panelOpen = false;
        s.fileVersions = {};
      });
    },

    closeTab: (id: string) => {
      set((s) => {
        const idx = s.tabs.findIndex((t) => t.id === id);
        if (idx === -1) return;
        s.tabs.splice(idx, 1);
        if (s.activeId === id) {
          s.activeId = s.tabs[idx]?.id ?? s.tabs[idx - 1]?.id ?? null;
        }
        if (s.tabs.length === 0) s.panelOpen = false;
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
      });
    },

    toggleMaximized: () => {
      set((s) => {
        s.maximized = !s.maximized;
      });
    },

    reset: () => {
      clearMediaUrlCache();
      set(() => ({ ...INITIAL_STATE }));
    },
  })),
);

registerAuthResetHandler(() => useArtifactsStore.getState().reset());
