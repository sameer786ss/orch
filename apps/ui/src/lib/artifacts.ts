import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import type { ToolDiffSummary } from "@orch/api-client";
import { clearDiffCache } from "./diffs";
import { clearMediaUrlCache } from "./images";
import type { DocumentArtifactKind } from "./native";
import { addSentryBreadcrumb } from "./sentry";
import { newId } from "./transport";
import { getBasename, getExt, toRelativeWorkspacePath } from "./utils";
import { useWorkspaceStore } from "./workspaces";

function normalizeWorkspacePath(path: string): string {
  const current = useWorkspaceStore.getState().current;
  return toRelativeWorkspacePath(path, current?.path, current?.repoDir);
}

export type ArtifactKind = "file" | "diff" | "terminal" | DocumentArtifactKind;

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
  if (state.activeId && state.tabs.some((t) => t.id === state.activeId)) return state.activeId;
  return state.tabs[0]?.id ?? null;
}

export const useArtifactsStore = create(
  immer<ArtifactsState & ArtifactsActions>((set) => ({
    ...INITIAL_STATE,

    openFile: (rawPath: string) => {
      const path = normalizeWorkspacePath(rawPath);
      const kind = resolveArtifactKind(path);
      const ext = getExt(path) || "none";
      addSentryBreadcrumb("artifact.open", "Opened artifact tab", { kind, extension: ext });
      set((s) => {
        const existing = s.tabs.find((t) => t.kind === kind && t.path === path);
        if (existing) {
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

    openDiff: (summary: ToolDiffSummary) => {
      const path = normalizeWorkspacePath(summary.path);
      const ext = getExt(path) || "none";
      addSentryBreadcrumb("artifact.open", "Opened diff tab", { kind: "diff", extension: ext });
      set((s) => {
        const existing = s.tabs.find((t) => t.kind === "diff" && t.diff?.blobId === summary.blobId);
        if (existing) {
          s.activeId = existing.id;
          s.panelOpen = true;
          return;
        }
        const base = getBasename(path || summary.path) || "Diff";
        const tab: ArtifactTab = {
          id: newId(),
          kind: "diff",
          path: path || summary.path,
          label: `${base} (diff)`,
          diff: summary,
        };
        s.tabs.push(tab);
        s.activeId = tab.id;
        s.panelOpen = true;
      });
    },

    openTerminal: () => {
      addSentryBreadcrumb("artifact.open", "Opened terminal tab", { kind: "terminal" });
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
        if (!path || path === ".") {
          for (const tab of s.tabs) {
            if (tab.path) {
              s.fileVersions[tab.path] = (s.fileVersions[tab.path] ?? 0) + 1;
            }
          }
        } else {
          s.fileVersions[path] = (s.fileVersions[path] ?? 0) + 1;
        }
      });
    },

    bumpTreeVersion: () => {
      set((s) => {
        s.treeVersion += 1;
        for (const tab of s.tabs) {
          if (tab.path) {
            s.fileVersions[tab.path] = (s.fileVersions[tab.path] ?? 0) + 1;
          }
        }
      });
    },

    dropWorkspaceTabs: () => {
      clearMediaUrlCache();
      clearDiffCache();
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
      clearMediaUrlCache();
      clearDiffCache();
      set((s) => {
        Object.assign(s, INITIAL_STATE);
      });
    },
  })),
);
