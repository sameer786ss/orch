import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import type { ToolDiffSummary } from "./diffs";
import { clearDiffCache } from "./diffs";
import { clearMediaUrlCache } from "./images";
import type { DocumentArtifactKind } from "./native";
import { addSentryBreadcrumb } from "./sentry";
import { newId } from "./transport";
import { getBasename, getExt, toRelativeWorkspacePath } from "./utils";
import { useWorkspaceStore } from "./workspaces";

function normalizeWorkspacePath(filePath: string): string {
  if (filePath.startsWith("upload://")) return filePath;
  const current = useWorkspaceStore.getState().current;
  return toRelativeWorkspacePath(filePath, current?.path, current?.repoDir);
}

function artifactDisplayName(cleanPath: string): string {
  if (cleanPath.startsWith("upload://")) {
    const rawName = getBasename(cleanPath.slice("upload://".length));
    return rawName.replace(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i,
      "",
    ) || rawName;
  }
  return getBasename(cleanPath);
}

export type ArtifactKind = "file" | "diff" | "terminal" | DocumentArtifactKind;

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
  diff?: ToolDiffSummary;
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
  openDiff: (summary: ToolDiffSummary) => void;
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
            label: artifactDisplayName(cleanPath),
          });
          s.activeId = id;
        }
        s.panelOpen = true;
      });
    },

    openDiff: (summary: ToolDiffSummary) => {
      const cleanPath = normalizeWorkspacePath(summary.path);
      addSentryBreadcrumb("ui", "open artifact diff");
      set((s) => {
        const id = `diff:${summary.id}`;
        const existing = s.tabs.find((t) => t.id === id);
        if (existing) {
          existing.diff = { ...summary, path: cleanPath };
          s.activeId = existing.id;
        } else {
          s.tabs.push({
            id,
            kind: "diff",
            path: cleanPath,
            label: getBasename(cleanPath),
            diff: { ...summary, path: cleanPath },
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

    fileWritten: (rawPath: string) => {
      const cleanPath = normalizeWorkspacePath(rawPath);
      set((s) => {
        s.treeVersion += 1;
        s.fileVersions[cleanPath] = (s.fileVersions[cleanPath] ?? 0) + 1;
      });
    },

    bumpTreeVersion: () => {
      set((s) => {
        s.treeVersion += 1;
      });
    },

    dropWorkspaceTabs: () => {
      clearDiffCache();
      clearMediaUrlCache();
      set((s) => {
        s.tabs = [];
        s.activeId = null;
        s.panelOpen = false;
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
      clearDiffCache();
      clearMediaUrlCache();
      set(() => ({ ...INITIAL_STATE }));
    },
  })),
);
