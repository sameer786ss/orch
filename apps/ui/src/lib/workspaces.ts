import type { ProjectDto } from "@orch/api-client";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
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

function projectToWorkspace(p: ProjectDto): WorkspaceRef {
  return {
    id: p.id,
    name: p.name,
    path: p.workspaceUri,
    repoUrl: p.repoUrl ?? undefined,
  };
}

type WorkspaceStatus = "idle" | "loading" | "ready";

interface WorkspaceState {
  status: WorkspaceStatus;
  scratchPath: string;
  current: WorkspaceRef | null;
  projects: WorkspaceRef[];
  busy: boolean;
  error: string | null;
}

interface WorkspaceActions {
  initialize: (initialProjects?: ProjectDto[] | null) => Promise<void>;
  refreshProjects: () => Promise<void>;
  select: (id: string) => Promise<void>;
  selectGeneral: () => Promise<void>;
  pickAndOpenLocal: () => Promise<boolean>;
  createLocal: (parentDir: string, folderName: string, initGit: boolean) => Promise<boolean>;
  createCloud: (name: string, path: string | null, repoUrl: string | null) => Promise<boolean>;
  remove: (id: string) => Promise<void>;
  warmActive: () => void;
  reset: () => void;
  dismissError: () => void;
  activePath: () => string;
}

const INITIAL_STATE: WorkspaceState = {
  status: "idle",
  scratchPath: runtime.defaultScratchPath,
  current: null,
  projects: [],
  busy: false,
  error: null,
};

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

async function fetchProjects(): Promise<ProjectDto[]> {
  const { data, error } = await api.GET("/v1/projects");
  if (error || !data) throw new Error(errorMessage(error ?? "Failed to load projects"));
  return data;
}

export const useWorkspaceStore = create(
  immer<WorkspaceState & WorkspaceActions>((set, get) => ({
    ...INITIAL_STATE,

    initialize: async (initialProjects) => {
      set((s) => {
        s.status = "loading";
        s.error = null;
      });
      try {
        const list = initialProjects ?? (await fetchProjects());
        const workspaces = list.map(projectToWorkspace);
        const saved = readSavedId();
        const current = saved ? (workspaces.find((p) => p.id === saved) ?? null) : null;

        set((s) => {
          s.status = "ready";
          s.projects = workspaces;
          s.current = current;
        });
        syncSentryScopeContext({
          target: runtime.target,
          workspace: current?.path ?? get().scratchPath,
          workspaceId: current?.id ?? null,
        });
      } catch (e) {
        captureSentryError(e, { area: "workspaces", action: "initialize" });
        set((s) => {
          s.status = "ready";
          s.error = errorMessage(e);
        });
      }
    },

    refreshProjects: async () => {
      const list = await fetchProjects();
      const workspaces = list.map(projectToWorkspace);
      set((s) => {
        s.projects = workspaces;
        if (s.current) {
          s.current = workspaces.find((p) => p.id === s.current!.id) ?? null;
        }
      });
    },

    select: async (id) => {
      const found = get().projects.find((p) => p.id === id) ?? null;
      saveActiveId(found?.id ?? null);
      set((s) => {
        s.current = found;
      });
      addSentryBreadcrumb("workspace", `select ${found?.path ?? "scratch"}`);
      syncSentryScopeContext({
        target: runtime.target,
        workspace: found?.path ?? get().scratchPath,
      });
      get().warmActive();
    },

    selectGeneral: async () => {
      saveActiveId(null);
      set((s) => {
        s.current = null;
      });
      syncSentryScopeContext({
        target: runtime.target,
        workspace: get().scratchPath,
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
        const ws = projectToWorkspace(created);
        set((s) => {
          s.projects = [ws, ...s.projects.filter((p) => p.id !== ws.id)];
          s.current = ws;
          s.busy = false;
        });
        saveActiveId(ws.id);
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
        const ws = projectToWorkspace(created);
        set((s) => {
          s.projects = [ws, ...s.projects.filter((p) => p.id !== ws.id)];
          s.current = ws;
          s.busy = false;
        });
        saveActiveId(ws.id);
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
        const ws = projectToWorkspace(data);
        set((s) => {
          s.projects = [ws, ...s.projects.filter((p) => p.id !== ws.id)];
          s.current = ws;
          s.busy = false;
        });
        saveActiveId(ws.id);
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
      const target = get().projects.find((p) => p.id === id);
      if (!target) return;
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
      set((s) => {
        s.projects = s.projects.filter((p) => p.id !== id);
        if (s.current?.id === id) {
          s.current = null;
          saveActiveId(null);
        }
      });
    },

    warmActive: () => {
      if (!__ORCH_IS_WEB__) return;
      const cur = get().current;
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

    reset: () => {
      set(() => ({ ...INITIAL_STATE }));
    },

    dismissError: () => {
      set((s) => {
        s.error = null;
      });
    },

    activePath: () => get().current?.path ?? get().scratchPath,
  })),
);
