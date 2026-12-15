import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { registerAuthResetHandler } from "./authReset";
import { clearMediaUrlCache } from "./images";
import { getActiveWorkspace } from "./projects";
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
  inlineContent?: string;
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
  openInlineDocument: (opts: { id: string; label: string; content: string; path?: string | null }) => void;
  openTerminal: () => void;
  fileWritten: (path: string) => void;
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
      const cleanPath = normalizeWorkspacePath(rawPath).trim();
      if (!cleanPath || cleanPath === ".") return;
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
            label: getBasename(cleanPath) || cleanPath,
          });
          s.activeId = id;
        }
        s.panelOpen = true;
      });
    },

    openInlineDocument: ({ id, label, content, path }) => {
      const normalizedPath = path ? normalizeWorkspacePath(path).trim() : "";
      const validPath = normalizedPath && normalizedPath !== "." ? normalizedPath : undefined;
      addSentryBreadcrumb("ui", "open inline document", { id });
      set((s) => {
        const existing = s.tabs.find((t) => t.id === id);
        if (existing) {
          existing.label = label;
          existing.inlineContent = content;
          existing.path = validPath ?? existing.path;
          s.activeId = existing.id;
        } else {
          s.tabs.push({
            id,
            kind: "file",
            path: validPath,
            label,
            inlineContent: content,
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
      if (!cleanPath) return;
      set((s) => {
        s.fileVersions[cleanPath] = (s.fileVersions[cleanPath] ?? 0) + 1;
      });
    },

    filesWritten: (rawPaths: readonly string[]) => {
      if (rawPaths.length === 0) return;
      set((s) => {
        const openPaths = new Set(s.tabs.map((t) => t.path).filter((p): p is string => Boolean(p)));
        for (const rawPath of rawPaths) {
          const cleanPath = normalizeWorkspacePath(rawPath);
          if (!cleanPath) continue;
          if (openPaths.has(cleanPath) || s.fileVersions[cleanPath] !== undefined) {
            s.fileVersions[cleanPath] = (s.fileVersions[cleanPath] ?? 0) + 1;
          }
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
