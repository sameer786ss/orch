import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import type { CloudProjectDto } from "@orch/api-client";
import { IS_WEB } from "./env";
import { native } from "./native";
import { addSentryBreadcrumb, syncSentryScopeContext } from "./sentry";
import { apiFor, cloudApi, errorMessage, localApi, type OrchTarget } from "./transport";

export const LOCAL_SCRATCH = "local://scratch";
export const CLOUD_SCRATCH = "cloud://scratch";
export const ACTIVE_STORAGE_KEY = "orch.workspace.active";

export interface WorkspaceRef {
  id: string;
  name: string;
  kind: OrchTarget;
  path: string;
  repoDir?: string;
  repoUrl?: string;
}

export function projectToWorkspace(p: CloudProjectDto): WorkspaceRef {
  const isLocal = p.workspace.startsWith("/") || p.workspace.startsWith("local://") || /^[a-zA-Z]:/.test(p.workspace);
  return {
    id: p.id,
    name: p.name,
    kind: isLocal ? "local" : "cloud",
    path: p.workspace,
    repoDir: p.repoDir,
    repoUrl: p.repoUrl,
  };
}

export function workspaceMode(ws: WorkspaceRef | null): OrchTarget {
  if (IS_WEB) return "cloud";
  return ws?.kind ?? "local";
}

export type WorkspaceStatus = "idle" | "loading" | "ready";

interface WorkspaceState {
  status: WorkspaceStatus;
  scratchPath: string;
  current: WorkspaceRef | null;
  projects: WorkspaceRef[];
  busy: boolean;
  error: string | null;
}

interface WorkspaceActions {
  initialize: (initialCloudProjects?: CloudProjectDto[] | null) => Promise<void>;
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
  scratchPath: IS_WEB ? CLOUD_SCRATCH : LOCAL_SCRATCH,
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

async function fetchProjectsFor(target: OrchTarget): Promise<CloudProjectDto[]> {
  const { data, error } = await apiFor(target).GET("/cloud/projects");
  if (error || !data) throw new Error(errorMessage(error ?? "Failed to load projects"));
  return data;
}

function folderLabel(path: string): string {
  const clean = path.replace(/[\\/]+$/, "");
  const idx = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return idx >= 0 ? clean.slice(idx + 1) || clean : clean || "Workspace";
}

export const useWorkspaceStore = create(
  immer<WorkspaceState & WorkspaceActions>((set, get) => {
    let initPromise: Promise<void> | null = null;
    let warmedId: string | null = null;

    const triggerWarm = (ws: WorkspaceRef | null) => {
      if (!ws || ws.kind !== "cloud" || warmedId === ws.id) return;
      warmedId = ws.id;
      void cloudApi.POST("/cloud/projects/{id}/warm", { params: { path: { id: ws.id } } }).catch(() => {});
    };

    const activateProject = async (target: WorkspaceRef | null, scratchPath: string) => {
      if (!target) {
        if (!IS_WEB) await native.resolveLocalDir(scratchPath).catch(() => scratchPath);
        saveActiveId(null);
        set((s) => {
          s.current = null;
          s.busy = false;
          s.error = null;
        });
        syncSentryScopeContext({
          workspace: scratchPath,
          workspaceId: null,
          target: workspaceMode(null),
        });
        addSentryBreadcrumb("workspace.switch", "Switched to scratch workspace", {
          workspace: scratchPath,
          target: workspaceMode(null),
        });
        return;
      }
      if (target.kind === "local" && !IS_WEB) {
        const resolved = await native.resolveLocalDir(target.path);
        target = { ...target, path: resolved };
      }
      saveActiveId(target.id);
      set((s) => {
        s.current = target;
        s.busy = false;
        s.error = null;
      });
      syncSentryScopeContext({
        workspace: target.path,
        workspaceId: target.id,
        target: workspaceMode(target),
      });
      addSentryBreadcrumb("workspace.switch", "Activated project workspace", {
        workspace: target.path,
        project_id: target.id,
        target: workspaceMode(target),
      });
      triggerWarm(target);
    };

    return {
      ...INITIAL_STATE,

      initialize: async (initialCloudProjects) => {
        if (initPromise) return initPromise;
        initPromise = (async () => {
          set((s) => {
            s.status = "loading";
            s.error = null;
          });
          try {
            const scratchPath = IS_WEB
              ? CLOUD_SCRATCH
              : await native.resolveLocalDir(LOCAL_SCRATCH).catch(() => LOCAL_SCRATCH);
            const [localDtos, cloudDtos] = await Promise.all([
              !IS_WEB ? fetchProjectsFor("local").catch(() => [] as CloudProjectDto[]) : Promise.resolve([] as CloudProjectDto[]),
              initialCloudProjects
                ? Promise.resolve(initialCloudProjects)
                : fetchProjectsFor("cloud").catch(() => [] as CloudProjectDto[]),
            ]);
            const list: WorkspaceRef[] = [];
            for (const p of localDtos) {
              if (p.workspace !== scratchPath) list.push(projectToWorkspace(p));
            }
            for (const p of cloudDtos) {
              if (!list.some((x) => x.id === p.id)) list.push(projectToWorkspace(p));
            }

            const savedId = readSavedId();
            const chosen = savedId ? (list.find((p) => p.id === savedId) ?? null) : null;
            set((s) => {
              s.scratchPath = scratchPath;
              s.projects = list;
            });
            await activateProject(chosen, scratchPath);
            set((s) => {
              s.status = "ready";
            });
          } catch (e) {
            set((s) => {
              s.error = errorMessage(e);
              s.status = "ready";
            });
          } finally {
            initPromise = null;
          }
        })();
        return initPromise;
      },

      refreshProjects: async () => {
        try {
          const scratchPath = get().scratchPath;
          const prevCurrent = get().current;
          const prevProjects = get().projects;
          const [localDtos, cloudDtos] = await Promise.all([
            !IS_WEB ? fetchProjectsFor("local").catch(() => [] as CloudProjectDto[]) : Promise.resolve([] as CloudProjectDto[]),
            fetchProjectsFor("cloud").catch(() => [] as CloudProjectDto[]),
          ]);
          const list: WorkspaceRef[] = [];
          for (const p of localDtos) {
            if (p.workspace !== scratchPath) {
              const ws = projectToWorkspace(p);
              const existing = prevProjects.find((x) => x.id === ws.id);
              list.push(existing && existing.kind === "local" ? { ...ws, path: existing.path } : ws);
            }
          }
          for (const p of cloudDtos) {
            if (!list.some((x) => x.id === p.id)) list.push(projectToWorkspace(p));
          }
          const matched = prevCurrent ? (list.find((p) => p.id === prevCurrent.id) ?? null) : null;
          const nextCurrent =
            matched && prevCurrent && matched.kind === "local"
              ? { ...matched, path: prevCurrent.path }
              : matched;
          set((s) => {
            s.projects = list;
            s.current = nextCurrent;
          });
          if (prevCurrent && !nextCurrent) {
            await activateProject(null, scratchPath);
          }
        } catch {
        }
      },

      select: async (id) => {
        const target = get().projects.find((p) => p.id === id);
        if (!target || get().current?.id === id) return;
        set((s) => {
          s.busy = true;
          s.error = null;
        });
        try {
          await activateProject(target, get().scratchPath);
        } catch (e) {
          set((s) => {
            s.busy = false;
            s.error = errorMessage(e);
          });
        }
      },

      selectGeneral: async () => {
        if (get().current === null) return;
        set((s) => {
          s.busy = true;
          s.error = null;
        });
        try {
          await activateProject(null, get().scratchPath);
        } catch (e) {
          set((s) => {
            s.busy = false;
            s.error = errorMessage(e);
          });
        }
      },

      pickAndOpenLocal: async () => {
        if (IS_WEB) return false;
        const selected = await native.pickDirectory();
        if (!selected) return false;
        set((s) => {
          s.busy = true;
          s.error = null;
        });
        try {
          const resolved = await native.resolveLocalDir(selected);
          const existing = get().projects.find((p) => p.kind === "local" && p.path === resolved);
          if (existing) {
            await activateProject(existing, get().scratchPath);
            return true;
          }
          const { data, error } = await localApi.POST("/cloud/projects", {
            body: { name: folderLabel(resolved), path: resolved, repoUrl: null },
          });
          if (error || !data) throw new Error(errorMessage(error ?? "Failed to open local workspace"));
          const ws = projectToWorkspace(data);
          set((s) => {
            s.projects.push(ws);
          });
          await activateProject(ws, get().scratchPath);
          return true;
        } catch (e) {
          set((s) => {
            s.busy = false;
            s.error = errorMessage(e);
          });
          return false;
        }
      },

      createLocal: async (parentDir, folderName, initGit) => {
        if (IS_WEB) return false;
        set((s) => {
          s.busy = true;
          s.error = null;
        });
        try {
          const createdPath = await native.createLocalWorkspace(parentDir, folderName, initGit);
          const { data, error } = await localApi.POST("/cloud/projects", {
            body: { name: folderLabel(createdPath), path: createdPath, repoUrl: null },
          });
          if (error || !data) throw new Error(errorMessage(error ?? "Failed to create local workspace"));
          const ws = projectToWorkspace(data);
          set((s) => {
            s.projects.push(ws);
          });
          await activateProject(ws, get().scratchPath);
          return true;
        } catch (e) {
          set((s) => {
            s.busy = false;
            s.error = errorMessage(e);
          });
          return false;
        }
      },

      createCloud: async (name, path, repoUrl) => {
        set((s) => {
          s.busy = true;
          s.error = null;
        });
        try {
          const { data, error } = await cloudApi.POST("/cloud/projects", {
            body: { name: name.trim(), path, repoUrl },
          });
          if (error || !data) throw new Error(errorMessage(error ?? "Failed to create cloud project"));
          const ws = projectToWorkspace(data);
          set((s) => {
            s.projects.push(ws);
          });
          await activateProject(ws, get().scratchPath);
          return true;
        } catch (e) {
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
        const { error } = await apiFor(target.kind).DELETE("/cloud/projects/{id}", {
          params: { path: { id } },
        });
        if (error) {
          throw new Error(errorMessage(error));
        }
        set((s) => {
          s.projects = s.projects.filter((p) => p.id !== id);
        });
        if (get().current?.id === id) {
          await activateProject(null, get().scratchPath);
        }
      },

      warmActive: () => triggerWarm(get().current),

      reset: () => {
        warmedId = null;
        initPromise = null;
        set((s) => Object.assign(s, INITIAL_STATE));
      },

      dismissError: () =>
        set((s) => {
          s.error = null;
        }),

      activePath: () => get().current?.path ?? get().scratchPath,
      activeTarget: () => workspaceMode(get().current),
    };
  }),
);
