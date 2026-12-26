import type {
  BootstrapResponseDto,
  BudgetStatusDto,
  ThreadSummaryDto,
  WorkspaceRefDto,
} from "@orch/api-client";
import { getClientConstants } from "@orch/api-client/pure";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import * as Sentry from "@sentry/react";
import { api, errorMessage } from "./transport";

export function isDefaultWorkspace(workspaceUri?: string | null): boolean {
  return !workspaceUri || workspaceUri === runtime.defaultScratchPath;
}

export function workspaceDisplayName(
  workspaceUri?: string | null,
  workspaceLabel?: string | null,
): string {
  if (workspaceLabel?.trim()) return workspaceLabel.trim();
  if (!workspaceUri || workspaceUri === runtime.defaultScratchPath) {
    return getClientConstants().defaultWorkspaceLabel;
  }
  const clean = workspaceUri.replace(/\/+$/, "");
  return clean.split("/").pop() || clean;
}

interface WorkspaceSelectionState {
  selectedWorkspaceUri: string | null;
  selectedWorkspaceLabel: string | null;
}

interface WorkspaceSelectionActions {
  setSelectedWorkspace: (ws: { workspaceUri: string; label?: string | null } | null) => void;
  reset: () => void;
}

export const useWorkspaceSelection = create(
  immer<WorkspaceSelectionState & WorkspaceSelectionActions>((set) => ({
    selectedWorkspaceUri: null,
    selectedWorkspaceLabel: null,

    setSelectedWorkspace: (ws) => {
      set((s) => {
        if (!ws || isDefaultWorkspace(ws.workspaceUri)) {
          s.selectedWorkspaceUri = null;
          s.selectedWorkspaceLabel = null;
        } else {
          s.selectedWorkspaceUri = ws.workspaceUri;
          s.selectedWorkspaceLabel = workspaceDisplayName(ws.workspaceUri, ws.label);
        }
      });
    },

    reset: () => {
      set((s) => {
        s.selectedWorkspaceUri = null;
        s.selectedWorkspaceLabel = null;
      });
    },
  })),
);

registerAuthResetHandler(() => useWorkspaceSelection.getState().reset());

export function getActiveWorkspace(): WorkspaceRefDto | null {
  const sel = useWorkspaceSelection.getState();
  const uri = sel.selectedWorkspaceUri ?? runtime.defaultScratchPath;
  const cached = queryClient.getQueryData<WorkspaceRefDto[]>(queryKeys.workspaces) ?? [];
  const hit = cached.find((w) => w.workspaceUri === uri);
  if (hit) return hit;
  return {
    workspaceUri: uri,
    label: sel.selectedWorkspaceLabel ?? workspaceDisplayName(uri),
    repoUrl: null,
    lastUsedAt: "",
  };
}

export function getActiveWorkspacePath(): string {
  return useWorkspaceSelection.getState().selectedWorkspaceUri ?? runtime.defaultScratchPath;
}

export function useBootstrapQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<BootstrapResponseDto>({
    queryKey: queryKeys.bootstrap,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/bootstrap");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to bootstrap workspace"));
      }
      queryClient.setQueryData(queryKeys.threads, data.threads);
      queryClient.setQueryData(queryKeys.workspaces, data.workspaces);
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
        throw new Error(errorMessage(error ?? "Failed to load budget"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 60_000,
  });
}

export function useThreadsQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<ThreadSummaryDto[]>({
    queryKey: queryKeys.threads,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/threads");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load threads"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 15_000,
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
    staleTime: 30_000,
  });
}

export function useCurrentWorkspace() {
  const { data: workspaces = [] } = useWorkspacesQuery();
  const selectedUri = useWorkspaceSelection((s) => s.selectedWorkspaceUri);
  const selectedLabel = useWorkspaceSelection((s) => s.selectedWorkspaceLabel);

  const workspacePath = selectedUri ?? runtime.defaultScratchPath;
  const matched = workspaces.find((w) => w.workspaceUri === workspacePath) ?? null;
  const label = matched?.label ?? selectedLabel ?? workspaceDisplayName(workspacePath);
  const current: WorkspaceRefDto = matched ?? {
    workspaceUri: workspacePath,
    label,
    repoUrl: null,
    lastUsedAt: "",
  };

  return {
    workspaces,
    current,
    workspacePath,
    label,
    isDefault: isDefaultWorkspace(workspacePath),
  };
}

export async function warmWorkspace(workspaceUri: string): Promise<void> {
  if (!workspaceUri) return;
  try {
    Sentry.addBreadcrumb({ category: "workspace", message: "warm workspace", data: { workspaceUri } });
    await api.POST("/v1/workspaces/warm", { body: { workspaceUri } });
  } catch (e) {
    Sentry.captureException(e, {
      level: "warning",
      tags: { area: "workspace", action: "warm" },
    });
  }
}

export async function selectWorkspace(
  ws: { workspaceUri: string; label?: string | null } | null,
): Promise<void> {
  useWorkspaceSelection.getState().setSelectedWorkspace(ws);
  const effectiveUri = ws?.workspaceUri ?? runtime.defaultScratchPath;
  void warmWorkspace(effectiveUri);
}

export async function pickAndOpenLocalWorkspace(): Promise<WorkspaceRefDto | null> {
  const dir = await runtime.pickDirectory();
  if (!dir) return null;
  const label = workspaceDisplayName(dir);
  const { data, error } = await api.POST("/v1/workspaces", {
    body: { label, workspaceUri: dir },
  });
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to register local workspace"));
  }
  queryClient.setQueryData<WorkspaceRefDto[]>(queryKeys.workspaces, (prev) => {
    const rest = (prev ?? []).filter((w) => w.workspaceUri !== data.workspaceUri);
    return [data, ...rest];
  });
  await selectWorkspace(data);
  return data;
}

export async function openLocalFolder(onError: (message: string) => void): Promise<void> {
  try {
    await pickAndOpenLocalWorkspace();
  } catch (e) {
    onError(errorMessage(e));
  }
}

export async function createCloudWorkspace(input: {
  label: string;
  repoUrl?: string;
  initGit?: boolean;
}): Promise<WorkspaceRefDto> {
  const { data, error } = await api.POST("/v1/workspaces", {
    body: {
      label: input.label.trim(),
      repoUrl: input.repoUrl?.trim() || undefined,
      initGit: input.initGit ?? false,
    },
  });
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to create workspace"));
  }
  queryClient.setQueryData<WorkspaceRefDto[]>(queryKeys.workspaces, (prev) => {
    const rest = (prev ?? []).filter((w) => w.workspaceUri !== data.workspaceUri);
    return [data, ...rest];
  });
  await selectWorkspace(data);
  return data;
}

export function applyWorkspaceDeleted(workspaceUri: string): void {
  queryClient.setQueryData<WorkspaceRefDto[]>(queryKeys.workspaces, (prev) =>
    (prev ?? []).filter((w) => w.workspaceUri !== workspaceUri),
  );
  queryClient.setQueryData<ThreadSummaryDto[]>(queryKeys.threads, (prev) =>
    (prev ?? []).filter((t) => t.workspaceUri !== workspaceUri),
  );
  queryClient.removeQueries({ queryKey: ["files", workspaceUri] });
  void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
  useWorkspaceSelection.setState((s) => {
    if (s.selectedWorkspaceUri === workspaceUri) {
      s.selectedWorkspaceUri = null;
      s.selectedWorkspaceLabel = null;
    }
  });
}

export async function deleteWorkspace(workspaceUri: string): Promise<void> {
  const { error } = await api.DELETE("/v1/workspaces", {
    params: { query: { workspaceUri } },
  });
  if (error) {
    throw new Error(errorMessage(error));
  }
  applyWorkspaceDeleted(workspaceUri);
}
