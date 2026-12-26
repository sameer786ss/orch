import { create } from 'zustand';
import type { DirEntryDto, FileSearchMatchDto } from '@orch/api-client';
import { WorkspaceFileIndex } from '@orch/api-client/pure';
import { orchApi } from './apiClient';

const indexMap = new Map<string, WorkspaceFileIndex>();
const searchSeqByWs = new Map<string, number>();
const pendingRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

function getOrCreateIndex(workspaceUri: string): WorkspaceFileIndex {
  let idx = indexMap.get(workspaceUri);
  if (!idx) {
    idx = new WorkspaceFileIndex();
    indexMap.set(workspaceUri, idx);
  }
  return idx;
}

export function dirCacheKey(workspaceUri: string, dir?: string): string {
  const cleanDir = dir?.trim() && dir.trim() !== '.' ? dir.trim() : '.';
  return `${workspaceUri}::${cleanDir}`;
}

export interface WorkspaceFilesState {
  indexedPaths: Record<string, string[]>;
  entriesByDir: Record<string, DirEntryDto[]>;
  loadingByDir: Record<string, boolean>;
  errorByDir: Record<string, string | null>;
  truncatedByDir: Record<string, boolean>;
  searchResults: Record<string, FileSearchMatchDto[]>;
  searchingByWs: Record<string, boolean>;
  activeDirByWs: Record<string, string>;

  loadWorkspaceIndex(workspaceUri: string): Promise<void>;
  loadWorkspaceDir(workspaceUri: string, dir?: string): Promise<DirEntryDto[]>;
  searchWorkspaceFiles(workspaceUri: string, query: string): Promise<FileSearchMatchDto[]>;
  applyFilesChanged(workspaceUri: string, paths: string[], fullRescan?: boolean): void;
  reset(): void;
}

export const useWorkspaceFilesStore = create<WorkspaceFilesState>((set, get) => ({
  indexedPaths: {},
  entriesByDir: {},
  loadingByDir: {},
  errorByDir: {},
  truncatedByDir: {},
  searchResults: {},
  searchingByWs: {},
  activeDirByWs: {},

  async loadWorkspaceIndex(workspaceUri) {
    if (!workspaceUri) return;
    try {
      const res = await orchApi.listFiles(workspaceUri);
      const idx = getOrCreateIndex(workspaceUri);
      idx.replaceEntries(res.entries);
      set((s) => ({
        indexedPaths: {
          ...s.indexedPaths,
          [workspaceUri]: [...idx.allFilePaths()],
        },
      }));
    } catch {
      // Non-fatal background index failure
    }
  },

  async loadWorkspaceDir(workspaceUri, dir = '.') {
    if (!workspaceUri) return [];
    const reqDir = dir.trim() || '.';
    const key = dirCacheKey(workspaceUri, reqDir);
    set((s) => ({
      activeDirByWs: { ...s.activeDirByWs, [workspaceUri]: reqDir },
      loadingByDir: { ...s.loadingByDir, [key]: true },
      errorByDir: { ...s.errorByDir, [key]: null },
    }));
    try {
      const res = await orchApi.listFiles(workspaceUri, reqDir);
      const sorted = [...res.entries].sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      set((s) => ({
        entriesByDir: { ...s.entriesByDir, [key]: sorted },
        loadingByDir: { ...s.loadingByDir, [key]: false },
        truncatedByDir: { ...s.truncatedByDir, [key]: res.truncated },
      }));
      return sorted;
    } catch (err) {
      set((s) => ({
        loadingByDir: { ...s.loadingByDir, [key]: false },
        errorByDir: {
          ...s.errorByDir,
          [key]: err instanceof Error ? err.message : 'Failed to list files',
        },
      }));
      return get().entriesByDir[key] ?? [];
    }
  },

  async searchWorkspaceFiles(workspaceUri, query) {
    const trimmed = query.trim();
    const seq = (searchSeqByWs.get(workspaceUri) ?? 0) + 1;
    searchSeqByWs.set(workspaceUri, seq);

    if (!trimmed) {
      set((s) => ({
        searchResults: { ...s.searchResults, [workspaceUri]: [] },
        searchingByWs: { ...s.searchingByWs, [workspaceUri]: false },
      }));
      return [];
    }

    const idx = getOrCreateIndex(workspaceUri);
    const localOnly = idx.mergeSearch(trimmed, [], false).matches;
    set((s) => ({
      searchResults: { ...s.searchResults, [workspaceUri]: localOnly },
      searchingByWs: { ...s.searchingByWs, [workspaceUri]: true },
    }));

    try {
      const res = await orchApi.searchFiles(workspaceUri, trimmed);
      if (searchSeqByWs.get(workspaceUri) !== seq) {
        return get().searchResults[workspaceUri] ?? [];
      }
      const merged = idx.mergeSearch(trimmed, res.matches, res.truncated).matches;
      set((s) => ({
        searchResults: { ...s.searchResults, [workspaceUri]: merged },
        searchingByWs: { ...s.searchingByWs, [workspaceUri]: false },
      }));
      return merged;
    } catch {
      if (searchSeqByWs.get(workspaceUri) === seq) {
        set((s) => ({
          searchingByWs: { ...s.searchingByWs, [workspaceUri]: false },
        }));
      }
      return localOnly;
    }
  },

  applyFilesChanged(workspaceUri, paths, fullRescan = false) {
    if (!workspaceUri) return;
    if (!fullRescan && paths.length > 0) {
      const idx = getOrCreateIndex(workspaceUri);
      idx.applyChangedPaths(paths);
      set((s) => ({
        indexedPaths: {
          ...s.indexedPaths,
          [workspaceUri]: [...idx.allFilePaths()],
        },
      }));
    }

    const existingTimer = pendingRefreshTimers.get(workspaceUri);
    if (existingTimer) clearTimeout(existingTimer);
    pendingRefreshTimers.set(
      workspaceUri,
      setTimeout(() => {
        pendingRefreshTimers.delete(workspaceUri);
        if (fullRescan) {
          void get().loadWorkspaceIndex(workspaceUri);
        }
        const activeDir = get().activeDirByWs[workspaceUri];
        if (activeDir) {
          void get().loadWorkspaceDir(workspaceUri, activeDir);
        }
      }, 450),
    );
  },

  reset() {
    for (const timer of pendingRefreshTimers.values()) {
      clearTimeout(timer);
    }
    pendingRefreshTimers.clear();
    searchSeqByWs.clear();
    indexMap.clear();
    set({
      indexedPaths: {},
      entriesByDir: {},
      loadingByDir: {},
      errorByDir: {},
      truncatedByDir: {},
      searchResults: {},
      searchingByWs: {},
      activeDirByWs: {},
    });
  },
}));
