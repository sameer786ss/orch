import type {
  BootstrapResponseDto,
  BudgetStatusDto,
  ThreadSummaryDto,
  WorkspaceRefDto,
} from "@orch/api-client";
import { getClientConstants } from "@orch/api-client/core";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import * as Sentry from "@sentry/react";
import { apiForWorkspace, cloudApi, errorMessage, isCloudWorkspaceUri } from "./transport";

export function isDefaultWorkspace(workspaceUri?: string | null): boolean {
  if (!workspaceUri) return true;
  const c = getClientConstants();
  return workspaceUri === c.localDefaultWorkspace || workspaceUri === c.cloudDefaultWorkspace;
}

export function defaultWorkspaceLabelFor(workspaceUri?: string | null): string {
  const c = getClientConstants();
  if (!runtime.supportsLocal) return c.defaultWorkspaceLabel;
  return isCloudWorkspaceUri(workspaceUri) ? "Default (Cloud)" : "Default (Local)";
}

export function workspaceDisplayName(
  workspaceUri?: string | null,
  workspaceLabel?: string | null,
): string {
  if (isDefaultWorkspace(workspaceUri)) {
    return defaultWorkspaceLabelFor(workspaceUri);
  }
  if (workspaceLabel?.trim()) return workspaceLabel.trim();
  const clean = (workspaceUri ?? "").replace(/\/+$/, "");
  return clean.split("/").pop() || clean;
}

function mergeThreads(lists: ThreadSummaryDto[][]): ThreadSummaryDto[] {
  const byId = new Map<string, ThreadSummaryDto>();
  for (const list of lists) {
    for (const thread of list) {
      byId.set(thread.id, thread);
    }
  }
  return Array.from(byId.values()).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

function mergeWorkspaces(lists: WorkspaceRefDto[][]): WorkspaceRefDto[] {
  const byUri = new Map<string, WorkspaceRefDto>();
  for (const list of lists) {
    for (const ws of list) {
      byUri.set(ws.workspaceUri, ws);
    }
  }
  return Array.from(byUri.values()).sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt));
}

export async function fetchMergedBootstrap(): Promise<BootstrapResponseDto> {
  if (!runtime.localApi) {
    const { data, error } = await cloudApi.GET("/v1/bootstrap");
    if (error || !data) {
      throw new Error(errorMessage(error ?? "Failed to bootstrap account"));
    }
    return data;
  }

  const [localRes, cloudRes] = await Promise.allSettled([
    runtime.localApi.GET("/v1/bootstrap"),
    cloudApi.GET("/v1/bootstrap"),
  ]);

  const localData =
    localRes.status === "fulfilled" && !localRes.value.error ? localRes.value.data : undefined;
  const cloudData =
    cloudRes.status === "fulfilled" && !cloudRes.value.error ? cloudRes.value.data : undefined;

  if (!localData && !cloudData) {
    const err =
      (localRes.status === "fulfilled" ? localRes.value.error : localRes.reason) ??
      (cloudRes.status === "fulfilled" ? cloudRes.value.error : cloudRes.reason) ??
      "Failed to bootstrap workspace";
    throw new Error(errorMessage(err));
  }

  const primary = (localData ?? cloudData)!;
  return {
    ...primary,
    vapidPublicKey: cloudData?.vapidPublicKey ?? localData?.vapidPublicKey ?? null,
    threads: mergeThreads([localData?.threads ?? [], cloudData?.threads ?? []]),
    workspaces: mergeWorkspaces([localData?.workspaces ?? [], cloudData?.workspaces ?? []]),
  };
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
        if (!ws) {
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
      const data = await fetchMergedBootstrap();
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
      const { data, error } = await cloudApi.GET("/v1/budget");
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
      if (!runtime.localApi) {
        const { data, error } = await cloudApi.GET("/v1/threads");
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to load threads"));
        }
        return data;
      }
      const [localRes, cloudRes] = await Promise.allSettled([
        runtime.localApi.GET("/v1/threads"),
        cloudApi.GET("/v1/threads"),
      ]);
      const localThreads =
        localRes.status === "fulfilled" && !localRes.value.error ? localRes.value.data : undefined;
      const cloudThreads =
        cloudRes.status === "fulfilled" && !cloudRes.value.error ? cloudRes.value.data : undefined;
      if (!localThreads && !cloudThreads) {
        throw new Error("Failed to load threads");
      }
      return mergeThreads([localThreads ?? [], cloudThreads ?? []]);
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
      if (!runtime.localApi) {
        const { data, error } = await cloudApi.GET("/v1/workspaces");
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to load workspaces"));
        }
        return data;
      }
      const [localRes, cloudRes] = await Promise.allSettled([
        runtime.localApi.GET("/v1/workspaces"),
        cloudApi.GET("/v1/workspaces"),
      ]);
      const localWs =
        localRes.status === "fulfilled" && !localRes.value.error ? localRes.value.data : undefined;
      const cloudWs =
        cloudRes.status === "fulfilled" && !cloudRes.value.error ? cloudRes.value.data : undefined;
      if (!localWs && !cloudWs) {
        throw new Error("Failed to load workspaces");
      }
      return mergeWorkspaces([localWs ?? [], cloudWs ?? []]);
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
  const label = isDefaultWorkspace(workspacePath)
    ? defaultWorkspaceLabelFor(workspacePath)
    : (matched?.label ?? selectedLabel ?? workspaceDisplayName(workspacePath));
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
    await apiForWorkspace(workspaceUri).POST("/v1/workspaces/warm", { body: { workspaceUri } });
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
  if (!runtime.localApi) return null;
  const dir = await runtime.pickDirectory();
  if (!dir) return null;
  const label = workspaceDisplayName(dir);
  const { data, error } = await runtime.localApi.POST("/v1/workspaces", {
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
  const { data, error } = await cloudApi.POST("/v1/workspaces", {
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
  void queryClient.invalidateQueries({ queryKey: queryKeys.policies() });
  useWorkspaceSelection.setState((s) => {
    if (s.selectedWorkspaceUri === workspaceUri) {
      s.selectedWorkspaceUri = null;
      s.selectedWorkspaceLabel = null;
    }
  });
}

export async function deleteWorkspace(workspaceUri: string): Promise<void> {
  const { error } = await apiForWorkspace(workspaceUri).DELETE("/v1/workspaces", {
    params: { query: { workspaceUri } },
  });
  if (error) {
    throw new Error(errorMessage(error));
  }
  applyWorkspaceDeleted(workspaceUri);
}
