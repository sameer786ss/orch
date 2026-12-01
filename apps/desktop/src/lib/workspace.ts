import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { getBasename } from "./utils";
import { clearImageCache } from "./images";
import { IS_WEB, platform } from "./platform";
import {
  getUserPref,
  setUserPref,
  errorMessage,
  newId,
  setWorkspace,
  createLocalWorkspace,
  activateCloudProject,
  listCloudProjects,
  createCloudProject,
  deleteCloudProject,
  deleteLocalWorkspace,
} from "./api";
import type { CloudProjectDto } from "./generated";

export type WorkspaceMode = "computer" | "cloud";

export interface LocalWorkspaceMeta {
  kind: "computer";
  id: string;
  name: string;
  path: string;
  createdAt: number;
}

export interface CloudWorkspaceMeta {
  kind: "cloud";
  id: string;
  name: string;
  path: string;
  createdAt: number;
  project: CloudProjectDto;
}

export type WorkspaceMeta = LocalWorkspaceMeta | CloudWorkspaceMeta;

export function workspaceMode(meta: WorkspaceMeta): WorkspaceMode {
  return meta.kind;
}

type WorkspaceStatus = "idle" | "loading" | "ready" | "error";

interface WorkspaceState {
  current: WorkspaceMeta | null;
  scratchPath: string;
  all: WorkspaceMeta[];
  mode: WorkspaceMode;
  status: WorkspaceStatus;
  busy: boolean;
  error: string | null;
}

interface WorkspaceActions {
  activePath: () => string;
  initialize: (initialCloudProjects?: CloudProjectDto[] | null) => Promise<void>;
  selectGeneral: () => Promise<void>;
  pickAndOpen: () => Promise<boolean>;
  createLocalFolder: (parentDir: string, folderName: string, initGit: boolean) => Promise<boolean>;
  createCloudProject: (name: string, path: string | null, repoUrl: string | null) => Promise<boolean>;
  switchTo: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  syncCloudProjects: () => Promise<void>;
  dismissError: () => void;
  reset: () => void;
}

type WorkspaceStore = WorkspaceState & WorkspaceActions;

const PREF_LAST_WORKSPACE = "lastWorkspaceId";
const PREF_LOCAL_WORKSPACES = "localWorkspaces";
const DEFAULT_SCRATCH = IS_WEB ? "cloud://scratch" : "local://scratch";

const INITIAL_STATE: WorkspaceState = {
  current: null,
  scratchPath: DEFAULT_SCRATCH,
  all: [],
  mode: IS_WEB ? "cloud" : "computer",
  status: "idle",
  busy: false,
  error: null,
};

function fromCloudDto(dto: CloudProjectDto): CloudWorkspaceMeta {
  return {
    kind: "cloud",
    id: dto.id,
    name: dto.name,
    path: dto.workspace,
    createdAt: dto.updatedAt,
    project: dto,
  };
}

function parseLocalList(raw: string | null): LocalWorkspaceMeta[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: LocalWorkspaceMeta[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== "string" || typeof rec.name !== "string" || typeof rec.path !== "string") continue;
    out.push({
      kind: "computer",
      id: rec.id,
      name: rec.name,
      path: rec.path,
      createdAt: Number(rec.createdAt) || 0,
    });
  }
  return out;
}

async function loadLocal(): Promise<LocalWorkspaceMeta[]> {
  if (IS_WEB) return [];
  return parseLocalList(await getUserPref(PREF_LOCAL_WORKSPACES, true));
}

async function saveLocal(list: WorkspaceMeta[]): Promise<void> {
  if (IS_WEB) return;
  const localOnly = list.filter((w): w is LocalWorkspaceMeta => w.kind === "computer");
  await setUserPref(PREF_LOCAL_WORKSPACES, JSON.stringify(localOnly), true);
}

async function loadLastId(): Promise<string | null> {
  return (await getUserPref(PREF_LAST_WORKSPACE, true)) ?? null;
}

async function saveLastId(id: string): Promise<void> {
  await setUserPref(PREF_LAST_WORKSPACE, id, true);
}

async function activateWorkspace(meta: WorkspaceMeta): Promise<WorkspaceMeta> {
  if (meta.kind === "cloud") {
    await activateCloudProject(meta.project);
    return meta;
  }
  const canonical = await setWorkspace(meta.path);
  return canonical === meta.path ? meta : { ...meta, path: canonical };
}

async function activateScratch(): Promise<string> {
  if (IS_WEB) {
    await setWorkspace("cloud://scratch");
    return "cloud://scratch";
  }
  return setWorkspace("local://scratch");
}

function mergeAll(localList: LocalWorkspaceMeta[], cloudList: CloudWorkspaceMeta[]): WorkspaceMeta[] {
  const map = new Map<string, WorkspaceMeta>();
  for (const w of cloudList) map.set(w.path, w);
  for (const w of localList) map.set(w.path, w);
  return Array.from(map.values());
}

function upsert(list: WorkspaceMeta[], meta: WorkspaceMeta): WorkspaceMeta[] {
  const index = list.findIndex((w) => w.id === meta.id || w.path === meta.path);
  if (index === -1) return [meta, ...list];
  const next = [...list];
  next[index] = meta;
  return next;
}

export const useWorkspaceStore = create(
  immer<WorkspaceStore>((set, get) => {
    let inProgress = false;
    let initializeEpoch = 0;

    const exclusive = async <T,>(task: () => Promise<T>): Promise<T | undefined> => {
      if (inProgress || get().busy) return undefined;
      inProgress = true;
      set((s) => { s.busy = true; });
      try {
        return await task();
      } catch (e) {
        set((s) => {
          s.error = errorMessage(e);
          s.status = "ready";
        });
        return undefined;
      } finally {
        inProgress = false;
        set((s) => { s.busy = false; });
      }
    };

    const commit = async (meta: WorkspaceMeta, list: WorkspaceMeta[]) => {
      await saveLocal(list);
      await saveLastId(meta.id);
      set((s) => {
        s.all = list;
        s.current = meta;
        s.mode = workspaceMode(meta);
        s.status = "ready";
        s.error = null;
      });
      clearImageCache();
    };

    return {
      ...INITIAL_STATE,

      activePath: () => get().current?.path ?? get().scratchPath,

      initialize: async (initialCloudProjects) => {
        const epoch = ++initializeEpoch;
        set((s) => {
          s.status = "loading";
          s.error = null;
        });
        const [localSettled, cloudSettled, lastSettled, scratchSettled] = await Promise.allSettled([
          loadLocal(),
          initialCloudProjects ? Promise.resolve(initialCloudProjects) : listCloudProjects(),
          loadLastId(),
          activateScratch(),
        ]);
        if (epoch !== initializeEpoch) return;
        const resolvedScratch =
          scratchSettled.status === "fulfilled" ? scratchSettled.value : DEFAULT_SCRATCH;
        const localList = localSettled.status === "fulfilled" ? localSettled.value : [];
        const cloudError = cloudSettled.status === "rejected" ? errorMessage(cloudSettled.reason) : null;
        const cloudList = cloudSettled.status === "fulfilled" ? cloudSettled.value.map(fromCloudDto) : [];
        const lastId = lastSettled.status === "fulfilled" ? lastSettled.value : null;
        const all = mergeAll(localList, cloudList);
        const last = lastId ? all.find((w) => w.id === lastId) ?? null : null;

        if (!last) {
          set((s) => {
            s.scratchPath = resolvedScratch;
            s.all = all;
            s.current = null;
            s.mode = IS_WEB ? "cloud" : "computer";
            s.status = "ready";
            s.error = cloudError ? `Cloud projects unavailable: ${cloudError}` : null;
          });
          clearImageCache();
          return;
        }

        try {
          const active = await activateWorkspace(last);
          if (epoch !== initializeEpoch) return;
          const next = upsert(all, active);
          if (active !== last) {
            await saveLocal(next);
            if (epoch !== initializeEpoch) return;
          }
          set((s) => {
            s.scratchPath = resolvedScratch;
            s.all = next;
            s.current = active;
            s.mode = workspaceMode(active);
            s.status = "ready";
            s.error = cloudError ? `Cloud projects unavailable: ${cloudError}` : null;
          });
          clearImageCache();
        } catch (e) {
          if (epoch !== initializeEpoch) return;
          const fallbackScratch = await activateScratch().catch(() => resolvedScratch);
          await saveLastId("").catch(() => undefined);
          set((s) => {
            s.scratchPath = fallbackScratch;
            s.all = all;
            s.current = null;
            s.mode = IS_WEB ? "cloud" : "computer";
            s.status = "ready";
            s.error = `Project "${last.name}" could not be opened: ${errorMessage(e)}`;
          });
          clearImageCache();
        }
      },

      selectGeneral: async () => {
        await exclusive(async () => {
          const resolvedScratch = await activateScratch();
          await saveLastId("");
          set((s) => {
            s.scratchPath = resolvedScratch;
            s.current = null;
            s.mode = IS_WEB ? "cloud" : "computer";
            s.status = "ready";
            s.error = null;
          });
          clearImageCache();
        });
      },

      pickAndOpen: async () => {
        if (IS_WEB) return false;
        const result = await exclusive(async () => {
          const selected = await platform.pickDirectory();
          if (!selected) return false;
          const canonical = await setWorkspace(selected);
          const name = getBasename(canonical) || canonical;
          const existing = get().all.find((w) => w.path === canonical);
          const meta: LocalWorkspaceMeta = {
            kind: "computer",
            id: existing?.id ?? newId(),
            name,
            path: canonical,
            createdAt: existing?.createdAt ?? Date.now(),
          };
          await commit(meta, upsert(get().all, meta));
          return true;
        });
        return Boolean(result);
      },

      createLocalFolder: async (parentDir, folderName, initGit) => {
        if (IS_WEB) return false;
        const result = await exclusive(async () => {
          const canonical = await createLocalWorkspace(parentDir, folderName, initGit);
          const meta: LocalWorkspaceMeta = {
            kind: "computer",
            id: newId(),
            name: getBasename(canonical) || canonical,
            path: canonical,
            createdAt: Date.now(),
          };
          await commit(meta, upsert(get().all, meta));
          return true;
        });
        return Boolean(result);
      },

      createCloudProject: async (name, path, repoUrl) => {
        const result = await exclusive(async () => {
          const dto = await createCloudProject(
            name.trim(),
            path?.trim() || null,
            repoUrl?.trim() || null
          );
          const meta = fromCloudDto(dto);
          await commit(meta, upsert(get().all, meta));
          return true;
        });
        return Boolean(result);
      },

      switchTo: async (id) => {
        await exclusive(async () => {
          const meta = get().all.find((w) => w.id === id);
          if (!meta) return;
          const active = await activateWorkspace(meta);
          await commit(active, upsert(get().all, active));
        });
      },

      remove: async (id) => {
        await exclusive(async () => {
          const target = get().all.find((w) => w.id === id);
          if (!target) return;
          if (target.kind === "cloud") await deleteCloudProject(target.id, target.path);
          else await deleteLocalWorkspace(target.path);
          const next = get().all.filter((w) => w.id !== id);
          await saveLocal(next);
          if (get().current?.id === id) {
            const resolvedScratch = await activateScratch();
            await saveLastId("");
            set((s) => {
              s.scratchPath = resolvedScratch;
              s.all = next;
              s.current = null;
              s.mode = IS_WEB ? "cloud" : "computer";
              s.status = "ready";
              s.error = null;
            });
            clearImageCache();
          } else {
            set((s) => {
              s.all = next;
              s.error = null;
            });
          }
        });
      },

      syncCloudProjects: async () => {
        if (get().status !== "ready") return;
        const cloudDtos = await listCloudProjects();
        if (get().status !== "ready") return;
        const cloudList = cloudDtos.map(fromCloudDto);
        let removedCurrent = false;
        set((s) => {
          const localList = s.all.filter((w): w is LocalWorkspaceMeta => w.kind === "computer");
          s.all = mergeAll(localList, cloudList);
          if (s.current?.kind === "cloud") {
            const refreshedCurrent = cloudList.find((w) => w.id === s.current?.id || w.path === s.current?.path);
            if (refreshedCurrent) s.current = refreshedCurrent;
            else {
              s.current = null;
              s.mode = IS_WEB ? "cloud" : "computer";
              removedCurrent = true;
            }
          }
        });
        if (removedCurrent) {
          clearImageCache();
          void activateScratch().then((scratch) => {
            set((s) => { s.scratchPath = scratch; });
          }).catch(() => undefined);
          void setUserPref(PREF_LAST_WORKSPACE, "", true).catch(() => undefined);
        }
      },

      dismissError: () => {
        set((s) => { s.error = null; });
      },

      reset: () => {
        initializeEpoch += 1;
        set((s) => { Object.assign(s, INITIAL_STATE); });
      },
    };
  })
);

