import type {
  BootstrapResponseDto,
  BudgetStatusDto,
  DirEntryDto,
  FileListResponseDto,
  FileSearchMatchDto,
  WorkspaceRefDto,
} from "@orch/api-client";
import { CLOUD_DEFAULT_WORKSPACE, DEFAULT_WORKSPACE_LABEL } from "@orch/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { api, errorMessage } from "../api/client";
import { registerAuthResetHandler } from "../auth/authReset";
import { useAuthStore } from "../auth/authStore";
import { preferences } from "../storage/preferences";
import { addSentryBreadcrumb, captureSentryError } from "../telemetry/sentry";
import { queryClient, queryKeys } from "./queryClient";

export function normalizeWorkspaceUri(uri?: string | null): string {
  const trimmed = uri?.trim() ?? "";
  if (!trimmed) return CLOUD_DEFAULT_WORKSPACE;
  if (trimmed === CLOUD_DEFAULT_WORKSPACE) return CLOUD_DEFAULT_WORKSPACE;
  return trimmed.replace(/\/+$/, "");
}

export function isScratchWorkspace(workspaceUri?: string | null): boolean {
  const norm = normalizeWorkspaceUri(workspaceUri);
  return !norm || norm === CLOUD_DEFAULT_WORKSPACE;
}

export function workspaceDisplayName(
  workspaceUri?: string | null,
  workspaceLabel?: string | null,
): string {
  if (workspaceLabel?.trim()) return workspaceLabel.trim();
  const norm = normalizeWorkspaceUri(workspaceUri);
  if (!norm || norm === CLOUD_DEFAULT_WORKSPACE) {
    return DEFAULT_WORKSPACE_LABEL;
  }
  const clean = norm.replace(/\/+$/, "");
  return clean.split("/").pop() || clean;
}

interface WorkspaceSelectionState {
  selectedWorkspaceUri: string;
  selectedWorkspaceLabel: string;
  warmedUris: Record<string, boolean>;
}

interface WorkspaceSelectionActions {
  setSelectedWorkspace: (ws: { workspaceUri?: string | null; label?: string | null } | null) => void;
  markWarmed: (workspaceUri: string) => void;
  reset: () => void;
}

const initialUri = preferences.getActiveWorkspaceUri() ?? CLOUD_DEFAULT_WORKSPACE;

export const useWorkspaceSelection = create(
  immer<WorkspaceSelectionState & WorkspaceSelectionActions>((set) => ({
    selectedWorkspaceUri: normalizeWorkspaceUri(initialUri),
    selectedWorkspaceLabel: workspaceDisplayName(initialUri),
    warmedUris: {},

    setSelectedWorkspace: (ws) => {
      const norm = normalizeWorkspaceUri(ws?.workspaceUri);
      const label = workspaceDisplayName(norm, ws?.label);
      preferences.setActiveWorkspaceUri(norm === CLOUD_DEFAULT_WORKSPACE ? null : norm);
      set((s) => {
        s.selectedWorkspaceUri = norm;
        s.selectedWorkspaceLabel = label;
      });
    },

    markWarmed: (workspaceUri) => {
      const norm = normalizeWorkspaceUri(workspaceUri);
      set((s) => {
        s.warmedUris[norm] = true;
      });
    },

    reset: () => {
      preferences.setActiveWorkspaceUri(null);
      set((s) => {
        s.selectedWorkspaceUri = CLOUD_DEFAULT_WORKSPACE;
        s.selectedWorkspaceLabel = DEFAULT_WORKSPACE_LABEL;
        s.warmedUris = {};
      });
    },
  })),
);

registerAuthResetHandler(() => useWorkspaceSelection.getState().reset());

export function getActiveWorkspace(): WorkspaceRefDto {
  const sel = useWorkspaceSelection.getState();
  const cached = queryClient.getQueryData<WorkspaceRefDto[]>(queryKeys.workspaces) ?? [];
  const hit = cached.find(
    (w) => normalizeWorkspaceUri(w.workspaceUri) === sel.selectedWorkspaceUri,
  );
  if (hit) return hit;
  return {
    workspaceUri: sel.selectedWorkspaceUri,
    label: sel.selectedWorkspaceLabel,
    repoUrl: null,
    lastUsedAt: "",
  };
}

export function applyWorkspaceDeleted(workspaceUri: string): void {
  const norm = normalizeWorkspaceUri(workspaceUri);
  queryClient.setQueryData<WorkspaceRefDto[]>(queryKeys.workspaces, (prev) =>
    (prev ?? []).filter((w) => normalizeWorkspaceUri(w.workspaceUri) !== norm),
  );
  if (useWorkspaceSelection.getState().selectedWorkspaceUri === norm) {
    useWorkspaceSelection.getState().setSelectedWorkspace(null);
  }
}

export function useBootstrapQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<BootstrapResponseDto>({
    queryKey: queryKeys.bootstrap,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/bootstrap");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load account"));
      }
      queryClient.setQueryData(queryKeys.threads, data.threads);
      queryClient.setQueryData(queryKeys.workspaces, data.workspaces);
      const currentUri = useWorkspaceSelection.getState().selectedWorkspaceUri;
      const matched = data.workspaces.find(
        (w) => normalizeWorkspaceUri(w.workspaceUri) === currentUri,
      );
      if (matched) {
        useWorkspaceSelection.getState().setSelectedWorkspace({
          workspaceUri: matched.workspaceUri,
          label: matched.label,
        });
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 60_000,
  });
}

export function useBudgetQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<BudgetStatusDto>({
    queryKey: queryKeys.budget,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/budget");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load usage"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 60_000,
  });
}

export function useWorkspacesQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<WorkspaceRefDto[]>({
    queryKey: queryKeys.workspaces,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/workspaces");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load workspaces"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 60_000,
  });
}

export function useCreateWorkspaceMutation() {
  return useMutation({
    mutationFn: async (input: { label: string; repoUrl?: string | null; initGit?: boolean }) => {
      addSentryBreadcrumb("workspace", "register workspace", { hasRepoUrl: Boolean(input.repoUrl) });
      const { data, error } = await api.POST("/v1/workspaces", {
        body: {
          label: input.label,
          repoUrl: input.repoUrl ?? null,
          initGit: input.initGit,
        },
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to create workspace"));
      }
      queryClient.setQueryData<WorkspaceRefDto[]>(queryKeys.workspaces, (prev) => {
        const list = (prev ?? []).filter(
          (w) => normalizeWorkspaceUri(w.workspaceUri) !== normalizeWorkspaceUri(data.workspaceUri),
        );
        return [data, ...list];
      });
      return data;
    },
  });
}

export function useDeleteWorkspaceMutation() {
  return useMutation({
    mutationFn: async (workspaceUri: string) => {
      addSentryBreadcrumb("workspace", "delete workspace", { workspaceUri });
      const { error } = await api.DELETE("/v1/workspaces", {
        params: { query: { workspaceUri } },
      });
      if (error) {
        throw new Error(errorMessage(error));
      }
      applyWorkspaceDeleted(workspaceUri);
      void queryClient.invalidateQueries({ queryKey: queryKeys.threads });
      void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
    },
    onError: (err) => {
      captureSentryError(err, { area: "workspace", action: "delete" });
    },
  });
}

export function warmWorkspaceInBackground(workspaceUri: string): void {
  const norm = normalizeWorkspaceUri(workspaceUri);
  if (useWorkspaceSelection.getState().warmedUris[norm]) return;
  useWorkspaceSelection.getState().markWarmed(norm);
  void api.POST("/v1/workspaces/warm", { body: { workspaceUri: norm } }).catch(() => undefined);
}

export async function listWorkspaceDir(
  workspaceUri: string,
  dir = "",
): Promise<FileListResponseDto> {
  const norm = normalizeWorkspaceUri(workspaceUri);
  const reqDir = dir || ".";
  return queryClient.fetchQuery({
    queryKey: queryKeys.fileDir(norm, reqDir),
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/files", {
        params: { query: { workspaceUri: norm, dir: reqDir } },
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to list directory"));
      }
      return data;
    },
    staleTime: 60_000,
  });
}

export async function searchWorkspaceFiles(
  workspaceUri: string,
  query: string,
): Promise<FileSearchMatchDto[]> {
  const norm = normalizeWorkspaceUri(workspaceUri);
  const clean = query.trim();
  if (!clean) return [];
  return queryClient.fetchQuery({
    queryKey: queryKeys.fileSearch(norm, clean),
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/files/search", {
        params: { query: { workspaceUri: norm, query: clean } },
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to search files"));
      }
      return data.matches;
    },
    staleTime: 30_000,
  });
}

export async function listMentionFiles(
  workspaceUri: string,
  query: string,
  limit = 20,
): Promise<DirEntryDto[]> {
  const norm = normalizeWorkspaceUri(workspaceUri);
  const index = await queryClient.fetchQuery({
    queryKey: queryKeys.fileIndex(norm),
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/files", {
        params: { query: { workspaceUri: norm } },
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to index workspace files"));
      }
      return { entries: data.entries, truncated: data.truncated };
    },
    staleTime: 60_000,
  });

  const q = query.trim().toLowerCase();
  const localHits = index.entries
    .filter((e) => !e.isDir && (!q || e.path.toLowerCase().includes(q)))
    .slice(0, limit);

  if (!q || !index.truncated || localHits.length >= limit) {
    return localHits;
  }

  const matches = await searchWorkspaceFiles(norm, query);
  const seen = new Set(localHits.map((e) => e.path));
  const merged = [...localHits];
  for (const m of matches) {
    if (seen.has(m.path)) continue;
    seen.add(m.path);
    const name = m.path.split("/").pop() || m.path;
    merged.push({ name, path: m.path, isDir: false });
    if (merged.length >= limit) break;
  }
  return merged;
}
