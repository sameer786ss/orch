import type { ProjectDto } from "@orch/api-client";
import {
  CLOUD_SCRATCH_WORKSPACE,
  CLOUD_WORKSPACE_PREFIX,
  LOCAL_SCRATCH_WORKSPACE,
} from "@orch/protocol";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { IS_WEB } from "./env";
import { native } from "./native";
import { addSentryBreadcrumb, captureSentryError, syncSentryScopeContext } from "./sentry";
import { cloudApi, errorMessage, getTargetClient, type OrchTarget } from "./transport";
import { getBasename } from "./utils";

const ACTIVE_STORAGE_KEY = "orch.workspace.active";

export interface WorkspaceRef {
  id: string;
  name: string;
  kind: OrchTarget;
  path: string;
  repoDir?: string;
  repoUrl?: string;
}

function projectToWorkspace(p: ProjectDto): WorkspaceRef {
  const isCloud = p.workspaceUri.startsWith(CLOUD_WORKSPACE_PREFIX);
  return {
    id: p.id,
    name: p.name,
    kind: isCloud ? "cloud" : "local",
    path: p.workspaceUri,
    repoUrl: p.repoUrl ?? undefined,
  };
}

export function workspaceMode(ws: WorkspaceRef | null): OrchTarget {
  if (IS_WEB) return "cloud";
  return ws?.kind ?? "local";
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
  initialize: (initialCloudProjects?: ProjectDto[] | null) => Promise<void>;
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
  activeTarget: () => OrchTarget;
}

const INITIAL_STATE: WorkspaceState = {
  status: "idle",
  scratchPath: IS_WEB ? CLOUD_SCRATCH_WORKSPACE : LOCAL_SCRATCH_WORKSPACE,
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
    // ignore
  }
}

async function fetchCloudProjects(): Promise<ProjectDto[]> {
  const { data, error } = await cloudApi.GET("/v1/projects");
  if (error || !data) throw new Error(errorMessage(error ?? "Failed to load cloud projects"));
  return data;
}

async function fetchLocalProjects(): Promise<ProjectDto[]> {
  if (IS_WEB || !window.orchDesktop) return [];
  try {
    const api = await getTargetClient("local");
    const { data, error, response } = await api.GET("/v1/projects");
    if (error || !data) {
      captureSentryError(error ?? "Failed to load local projects", {
        area: "workspaces",
        action: "fetch_local_projects",
        status: response.status,
      });
      return [];
    }
    return data;
  } catch (err) {
    captureSentryError(err, { area: "workspaces", action: "fetch_local_projects" });
    return [];
  }
}

export const useWorkspaceStore = create(
  immer<WorkspaceState & WorkspaceActions>((set, get) => ({
    ...INITIAL_STATE,

    initialize: async (initialCloudProjects) => {
      set((s) => {
        s.status = "loading";
        s.error = null;
      });
      try {
        const [localList, cloudList] = await Promise.all([
          fetchLocalProjects(),
          initialCloudProjects
            ? Promise.resolve(initialCloudProjects)
            : fetchCloudProjects().catch((err) => {
                captureSentryError(err, { area: "workspaces", action: "fetch_cloud_projects" });
                return [] as ProjectDto[];
              }),
        ]);
        const merged = [...localList, ...cloudList].map(projectToWorkspace);
        const saved = readSavedId();
        const current = saved ? (merged.find((p) => p.id === saved) ?? null) : null;

        set((s) => {
          s.status = "ready";
          s.projects = merged;
          s.current = current;
        });
        syncSentryScopeContext({
          target: current ? current.kind : workspaceMode(null),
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
      const [localList, cloudList] = await Promise.all([
        fetchLocalProjects(),
        fetchCloudProjects().catch((err) => {
          captureSentryError(err, { area: "workspaces", action: "refresh_cloud_projects" });
          return [] as ProjectDto[];
        }),
      ]);
      const merged = [...localList, ...cloudList].map(projectToWorkspace);
      set((s) => {
        s.projects = merged;
        if (s.current) {
          s.current = merged.find((p) => p.id === s.current!.id) ?? null;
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
        target: workspaceMode(found),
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
        target: workspaceMode(null),
        workspace: get().scratchPath,
      });
    },

    pickAndOpenLocal: async () => {
      const dir = await native.pickDirectory();
      if (!dir) return false;
      set((s) => {
        s.busy = true;
        s.error = null;
      });
      try {
        const api = await getTargetClient("local");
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
      set((s) => {
        s.busy = true;
        s.error = null;
      });
      try {
        const cleanParent = parentDir.replace(/[\\/]+$/, "");
        const workspaceUri = `${cleanParent}/${folderName.trim()}`;
        const api = await getTargetClient("local");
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
      set((s) => {
        s.busy = true;
        s.error = null;
      });
      try {
        const { data, error } = await cloudApi.POST("/v1/projects", {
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
      const api = await getTargetClient(target.kind);
      const { error, response } = await api.DELETE("/v1/projects/{id}", {
        params: { path: { id } },
      });
      if (error) {
        captureSentryError(error, {
          area: "workspaces",
          action: "delete_project",
          status: response.status,
          extra: { target: target.kind, projectId: id },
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
      const cur = get().current;
      if (cur?.kind === "cloud") {
        void cloudApi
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

    activeTarget: () => workspaceMode(get().current),
  })),
);
