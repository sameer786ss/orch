import type { AgentControllerThreadInfo } from "@mastra/client-js";
import type {
  BootstrapResponseDto,
  BudgetStatusDto,
  ProjectDto,
} from "@orch/api-client";
import { ORCH_AGENT_CONTROLLER_ID } from "@orch/protocol";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { mastraClient } from "./mastraClient";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import { addSentryBreadcrumb, captureSentryError, syncSentryScopeContext } from "./sentry";
import { api, errorMessage } from "./transport";
import { getBasename } from "./utils";

const ACTIVE_STORAGE_KEY = "orch.workspace.active";

export interface WorkspaceRef {
  id: string;
  name: string;
  path: string;
  repoDir?: string;
  repoUrl?: string;
}

export function projectToWorkspace(p: ProjectDto): WorkspaceRef {
  return {
    id: p.id,
    name: p.name,
    path: p.workspaceUri,
    repoUrl: p.repoUrl ?? undefined,
  };
}

function readSavedId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveActiveId(id: string | null): void {
  try {
    if (id) localStorage.setItem(ACTIVE_STORAGE_KEY, id);
    else localStorage.removeItem(ACTIVE_STORAGE_KEY);
  } catch {
  }
}

interface WorkspaceUiState {
  activeId: string | null;
  busy: boolean;
  error: string | null;
}

interface WorkspaceUiActions {
  select: (id: string) => void;
  selectGeneral: () => void;
  pickAndOpenLocal: () => Promise<boolean>;
  createLocal: (parentDir: string, folderName: string, initGit: boolean) => Promise<boolean>;
  createCloud: (name: string, path: string | null, repoUrl: string | null) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  warmActive: () => void;
  dismissError: () => void;
  reset: () => void;
}

export const useWorkspaceSelection = create(
  immer<WorkspaceUiState & WorkspaceUiActions>((set, get) => ({
    activeId: readSavedId(),
    busy: false,
    error: null,

    select: (id) => {
      const projects = queryClient.getQueryData<ProjectDto[]>(queryKeys.projects) ?? [];
      const found = projects.find((p) => p.id === id) ?? null;
      const nextId = found?.id ?? null;
      saveActiveId(nextId);
      set((s) => {
        s.activeId = nextId;
      });
      addSentryBreadcrumb("workspace", `select ${found?.workspaceUri ?? "scratch"}`);
      syncSentryScopeContext({
        target: runtime.target,
        workspace: found?.workspaceUri ?? runtime.defaultScratchPath,
        workspaceId: nextId,
      });
      get().warmActive();
    },

    selectGeneral: () => {
      saveActiveId(null);
      set((s) => {
        s.activeId = null;
      });
      syncSentryScopeContext({
        target: runtime.target,
        workspace: runtime.defaultScratchPath,
        workspaceId: null,
      });
    },

    pickAndOpenLocal: async () => {
      if (__ORCH_IS_WEB__) return false;
      const dir = await runtime.pickDirectory();
      if (!dir) return false;
      set((s) => {
        s.busy = true;
        s.error = null;
      });
      try {
        const { data: created, error } = await api.POST("/v1/projects", {
          body: {
            name: getBasename(dir) || "Workspace",
            workspaceUri: dir,
          },
        });
        if (error || !created) {
          throw new Error(errorMessage(error ?? "Failed to open directory"));
        }
        queryClient.setQueryData<ProjectDto[]>(queryKeys.projects, (prev = []) => [
          created,
          ...prev.filter((p) => p.id !== created.id),
        ]);
        saveActiveId(created.id);
        set((s) => {
          s.activeId = created.id;
          s.busy = false;
        });
        return true;
      } catch (e) {
        captureSentryError(e, { area: "workspaces", action: "pick_and_open_local" });
        set((s) => {
          s.busy = false;
          s.error = errorMessage(e);
        });
        return false;
      }
    },

    createLocal: async (parentDir, folderName, initGit) => {
      if (__ORCH_IS_WEB__) return false;
      set((s) => {
        s.busy = true;
        s.error = null;
      });
      try {
        const cleanParent = parentDir.replace(/[\\/]+$/, "");
        const workspaceUri = `${cleanParent}/${folderName.trim()}`;
        const { data: created, error } = await api.POST("/v1/projects", {
          body: {
            name: folderName.trim(),
            workspaceUri,
            initGit,
          },
        });
        if (error || !created) {
          throw new Error(errorMessage(error ?? "Failed to create project"));
        }
        queryClient.setQueryData<ProjectDto[]>(queryKeys.projects, (prev = []) => [
          created,
          ...prev.filter((p) => p.id !== created.id),
        ]);
        saveActiveId(created.id);
        set((s) => {
          s.activeId = created.id;
          s.busy = false;
        });
        return true;
      } catch (e) {
        captureSentryError(e, { area: "workspaces", action: "create_local" });
        set((s) => {
          s.busy = false;
          s.error = errorMessage(e);
        });
        return false;
      }
    },

    createCloud: async (name, _path, repoUrl) => {
      if (!__ORCH_IS_WEB__) return false;
      set((s) => {
        s.busy = true;
        s.error = null;
      });
      try {
        const { data, error } = await api.POST("/v1/projects", {
          body: { name: name.trim(), repoUrl: repoUrl?.trim() || null },
        });
        if (error || !data) throw new Error(errorMessage(error ?? "Failed to create cloud project"));
        queryClient.setQueryData<ProjectDto[]>(queryKeys.projects, (prev = []) => [
          data,
          ...prev.filter((p) => p.id !== data.id),
        ]);
        saveActiveId(data.id);
        set((s) => {
          s.activeId = data.id;
          s.busy = false;
        });
        get().warmActive();
        return true;
      } catch (e) {
        captureSentryError(e, { area: "workspaces", action: "create_cloud" });
        set((s) => {
          s.busy = false;
          s.error = errorMessage(e);
        });
        return false;
      }
    },

    remove: async (id) => {
      const { error, response } = await api.DELETE("/v1/projects/{id}", {
        params: { path: { id } },
      });
      if (error) {
        captureSentryError(error, {
          area: "workspaces",
          action: "delete_project",
          status: response.status,
          extra: { target: runtime.target, projectId: id },
        });
      }
      queryClient.setQueryData<ProjectDto[]>(queryKeys.projects, (prev = []) =>
        prev.filter((p) => p.id !== id),
      );
      if (get().activeId === id) {
        saveActiveId(null);
        set((s) => {
          s.activeId = null;
        });
      }
    },

    warmActive: () => {
      if (!__ORCH_IS_WEB__) return;
      const cur = getActiveWorkspace();
      if (cur) {
        void api
          .POST("/v1/projects/{id}/warm", { params: { path: { id: cur.id } } })
          .catch((err) => {
            captureSentryError(err, {
              area: "workspaces",
              action: "warm_cloud_project",
              level: "warning",
              extra: { projectId: cur.id },
            });
          });
      }
    },

    dismissError: () => {
      set((s) => {
        s.error = null;
      });
    },

    reset: () => {
      set({ activeId: readSavedId(), busy: false, error: null });
    },
  })),
);

registerAuthResetHandler(() => useWorkspaceSelection.getState().reset());

export function getActiveWorkspace(): WorkspaceRef | null {
  const activeId = useWorkspaceSelection.getState().activeId;
  if (!activeId) return null;
  const list = queryClient.getQueryData<ProjectDto[]>(queryKeys.projects) ?? [];
  const found = list.find((p) => p.id === activeId);
  return found ? projectToWorkspace(found) : null;
}

export function getActiveWorkspacePath(): string {
  return getActiveWorkspace()?.path ?? runtime.defaultScratchPath;
}

export function useBootstrapQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<BootstrapResponseDto>({
    queryKey: queryKeys.bootstrap,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/bootstrap");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to bootstrap"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 5 * 60_000,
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
  });
}

export function useProjectsQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<ProjectDto[]>({
    queryKey: queryKeys.projects,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/projects");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load projects"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 60_000,
  });
}

export function useCurrentWorkspace() {
  const { data: rawProjects = [] } = useProjectsQuery();
  const activeId = useWorkspaceSelection((s) => s.activeId);
  return useMemo(() => {
    const projects = rawProjects.map(projectToWorkspace);
    const current = activeId ? (projects.find((p) => p.id === activeId) ?? null) : null;
    return {
      projects,
      current,
      workspacePath: current?.path ?? runtime.defaultScratchPath,
    };
  }, [rawProjects, activeId]);
}

export function useThreadsQuery(workspaceUri: string) {
  const authStatus = useAuthStore((s) => s.status);
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery<AgentControllerThreadInfo[]>({
    queryKey: queryKeys.threads(workspaceUri),
    queryFn: async () => {
      if (!userId) return [];
      return mastraClient
        .getAgentController(ORCH_AGENT_CONTROLLER_ID)
        .session(userId)
        .listThreads({ limit: 100, tags: { workspaceUri } });
    },
    enabled: authStatus === "signedIn" && Boolean(userId) && Boolean(workspaceUri),
    staleTime: 15_000,
  });
}
