import { basenameOfPath, fileExt } from "@orch/api-client/core";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { registerAuthResetHandler } from "./authReset";
import { clearMediaUrlCache } from "./images";
import * as Sentry from "@sentry/react";
import { newId } from "./transport";
import { toRelativeWorkspacePath, type DocumentArtifactKind } from "./utils";
import { getActiveWorkspace } from "./workspaces";

function normalizeWorkspacePath(filePath: string): string {
  const current = getActiveWorkspace();
  return toRelativeWorkspacePath(filePath, current?.workspaceUri);
}

export type ArtifactKind = "file" | "terminal" | DocumentArtifactKind;

function resolveArtifactKind(filePath: string): ArtifactKind {
  const ext = fileExt(filePath);
  if (ext === "pdf" || ext === "docx" || ext === "xlsx" || ext === "pptx") return ext;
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
  preferredDiff: Record<string, boolean>;
}

interface ArtifactsActions {
  openFile: (path: string, opts?: { preferDiff?: boolean }) => void;
  openTerminal: () => void;
  filesWritten: (paths: readonly string[]) => void;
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
  preferredDiff: {},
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

    openFile: (rawPath: string, opts?: { preferDiff?: boolean }) => {
      const cleanPath = normalizeWorkspacePath(rawPath).trim();
      if (!cleanPath || cleanPath === ".") return;
      const kind = resolveArtifactKind(cleanPath);
      const ext = fileExt(cleanPath) || "none";
      Sentry.addBreadcrumb({ category: "ui", message: `open artifact ${kind}`, data: { ext } });
      set((s) => {
        if (opts?.preferDiff !== undefined) {
          s.preferredDiff[cleanPath] = opts.preferDiff;
        }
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
            label: basenameOfPath(cleanPath) || cleanPath,
          });
          s.activeId = id;
        }
        s.panelOpen = true;
      });
    },

    openTerminal: () => {
      Sentry.addBreadcrumb({ category: "ui", message: "open artifact terminal" });
      set((s) => {
        const id = `terminal:${newId()}`;
        s.tabs.push({ id, kind: "terminal", label: "Terminal" });
        s.activeId = id;
        s.panelOpen = true;
      });
    },

    filesWritten: (rawPaths: readonly string[]) => {
      if (rawPaths.length === 0) return;
      set((s) => {
        for (const rawPath of rawPaths) {
          const cleanPath = normalizeWorkspacePath(rawPath);
          if (!cleanPath || cleanPath === ".") continue;
          s.fileVersions[cleanPath] = (s.fileVersions[cleanPath] ?? 0) + 1;
        }
      });
    },

    dropWorkspaceTabs: () => {
      clearMediaUrlCache();
      set((s) => {
        s.tabs = [];
        s.activeId = null;
        s.panelOpen = false;
        s.fileVersions = {};
        s.preferredDiff = {};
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
