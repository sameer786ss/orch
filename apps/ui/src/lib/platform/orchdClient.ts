import type {
  AttachmentView,
  BlobRef,
  CloudProjectDto,
  DictationEvent,
  SessionPatch,
} from "../generated";
import { normalizePath } from "../utils";
import type {
  FileEntry,
  OrchClient,
  OrchTarget,
  PlatformAdapter,
  PlatformEventName,
  PlatformEvents,
  PlatformShell,
} from "./types";
import { getOrchWorker } from "./workerClient";

const CLOUD_WORKSPACE_PREFIX = "cloud://";

type ActiveWorkspace =
  | { kind: "local"; path: string }
  | { kind: "cloud"; project: CloudProjectDto };

const SCRATCH_CLOUD_PROJECT: CloudProjectDto = {
  id: "scratch",
  name: "Scratch",
  workspace: "cloud://scratch",
  repoDir: "/home/user/workspace/scratch",
  repoUrl: "",
  updatedAt: 0,
};

class TypedEventBus {
  private listeners = new Map<PlatformEventName, Set<(payload: never) => void>>();

  on<K extends PlatformEventName>(
    name: K,
    handler: (payload: PlatformEvents[K]) => void,
  ): () => void {
    let set = this.listeners.get(name);
    if (!set) {
      set = new Set();
      this.listeners.set(name, set);
    }
    const fn = handler as (payload: never) => void;
    set.add(fn);
    return () => {
      set?.delete(fn);
    };
  }

  emit<K extends PlatformEventName>(name: K, payload: PlatformEvents[K]): void {
    const set = this.listeners.get(name);
    if (!set) return;
    for (const fn of set) {
      (fn as (p: PlatformEvents[K]) => void)(payload);
    }
  }
}

function absoluteCloudPath(repoDir: string, rawPath: string): string {
  const cleanRoot = normalizePath(repoDir).replace(/\/+$/, "");
  const norm = normalizePath(rawPath.trim().replace(/^file:\/\//, ""));
  if (norm === cleanRoot || norm.startsWith(`${cleanRoot}/`)) return norm;
  const rel = norm.replace(/^\/+/, "");
  return rel ? `${cleanRoot}/${rel}` : cleanRoot;
}

function relativeCloudPath(repoDir: string, absPath: string): string {
  const prefix = `${repoDir.replace(/\/+$/, "")}/`;
  return absPath.startsWith(prefix) ? absPath.slice(prefix.length) : absPath;
}

function isAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b401\b|unauthorized|authentication required/i.test(msg);
}

export function createOrchdPlatform(shell: PlatformShell): PlatformAdapter {
  const bus = new TypedEventBus();
  let activeWorkspace: ActiveWorkspace | null = null;
  let activeUserId: string | null = null;
  let localConfigured = false;
  let clientPromise: Promise<OrchClient> | null = null;

  const mediaUrlCache = new Map<string, string>();
  const mediaInFlight = new Map<string, Promise<string | null>>();

  async function ensureWorker(): Promise<OrchClient> {
    if (!clientPromise) {
      clientPromise = (async () => {
        if (shell.createClient) {
          if (!shell.isWeb && !localConfigured) {
            const info = await shell.getLocalOrchd();
            if (info) localConfigured = true;
          }
          return shell.createClient();
        }
        const gw = await shell.getGatewayBaseUrl();
        const w = getOrchWorker(gw);
        if (!shell.isWeb && !localConfigured) {
          const info = await shell.getLocalOrchd();
          if (info) {
            await w.setLocalOrchd(info.baseUrl, info.token);
            localConfigured = true;
          }
        }
        return w;
      })();
    }
    return clientPromise;
  }

  async function syncCloudToken(w: OrchClient, forceRefresh = false): Promise<void> {
    if (shell.createClient && !forceRefresh) return;
    const token = await shell.getGatewayToken(forceRefresh);
    await w.setCloudToken(token);
  }

  async function withCloud<T>(fn: (w: OrchClient) => Promise<T>): Promise<T> {
    const w = await ensureWorker();
    await syncCloudToken(w, false);
    try {
      return await fn(w);
    } catch (err) {
      if (isAuthError(err)) {
        await syncCloudToken(w, true);
        return await fn(w);
      }
      throw err;
    }
  }

  async function withTarget<T>(
    target: OrchTarget,
    fn: (w: OrchClient) => Promise<T>,
  ): Promise<T> {
    if (target === "cloud") return withCloud(fn);
    const w = await ensureWorker();
    return fn(w);
  }

  function targetForWorkspace(workspacePath: string): OrchTarget {
    return workspacePath.trim().startsWith(CLOUD_WORKSPACE_PREFIX) || shell.isWeb
      ? "cloud"
      : "local";
  }

  async function ensureActiveWorkspace(): Promise<ActiveWorkspace> {
    if (activeWorkspace) return activeWorkspace;
    if (shell.isWeb) {
      activeWorkspace = { kind: "cloud", project: SCRATCH_CLOUD_PROJECT };
      return activeWorkspace;
    }
    const info = await shell.getLocalOrchd();
    activeWorkspace = info
      ? { kind: "local", path: info.scratchDir }
      : { kind: "cloud", project: SCRATCH_CLOUD_PROJECT };
    return activeWorkspace;
  }

  async function activeTarget(): Promise<{
    target: OrchTarget;
    ws: ActiveWorkspace;
    workspaceUri: string;
  }> {
    const ws = await ensureActiveWorkspace();
    if (ws.kind === "cloud") {
      return { target: "cloud", ws, workspaceUri: ws.project.workspace };
    }
    return { target: "local", ws, workspaceUri: ws.path };
  }

  function clearMediaCacheInternal() {
    for (const url of mediaUrlCache.values()) URL.revokeObjectURL(url);
    mediaUrlCache.clear();
    mediaInFlight.clear();
  }

  async function fetchObjectUrl(
    cacheKey: string,
    loader: () => Promise<ArrayBuffer>,
  ): Promise<string | null> {
    const cached = mediaUrlCache.get(cacheKey);
    if (cached) return cached;
    const inflight = mediaInFlight.get(cacheKey);
    if (inflight) return inflight;
    const promise = (async () => {
      try {
        const bytes = await loader();
        const url = URL.createObjectURL(new Blob([bytes]));
        mediaUrlCache.set(cacheKey, url);
        return url;
      } catch {
        return null;
      } finally {
        mediaInFlight.delete(cacheKey);
      }
    })();
    mediaInFlight.set(cacheKey, promise);
    return promise;
  }

  function startEventLoops() {
    void (async () => {
      const w = await ensureWorker();
      try {
        await syncCloudToken(w, false);
      } catch {
      }
      await w.userEventsStart("cloud", (ev) => bus.emit("cloud-event", ev));
      if (!shell.isWeb && localConfigured) {
        await w.userEventsStart("local", (ev) => {
          if (ev.type === "sessionChanged" || ev.type === "sessionDeleted") {
            bus.emit("sessions-updated", undefined);
          }
          bus.emit("cloud-event", ev);
        });
      }
    })();
  }

  function stopEventLoops() {
    if (!clientPromise) return;
    void clientPromise.then((w) => {
      void w.userEventsStop("cloud");
      void w.userEventsStop("local");
    });
  }

  function onAuthUserChanged(uid: string | null) {
    if (uid === activeUserId) return;
    activeUserId = uid;
    if (uid) {
      startEventLoops();
    } else {
      stopEventLoops();
      activeWorkspace = null;
      clearMediaCacheInternal();
      if (clientPromise) {
        void clientPromise.then((w) => {
          void w.setCloudToken("");
          void w.sessionReset();
        });
      }
    }
  }

  function prefStorageKey(key: string, scoped = false): string {
    const uid = activeUserId || shell.getCurrentUserId() || "anon";
    return scoped ? `orch:pref:${uid}:${key}` : `orch:pref:${key}`;
  }

  function wrapPatchForwarder(onEvent: (patch: SessionPatch) => void) {
    return (patch: SessionPatch) => {
      if (patch.type === "fileInvalidated") {
        bus.emit("file-written", { path: patch.path });
      }
      onEvent(patch);
    };
  }

  return {
    isWeb: shell.isWeb,

    initApp() {
      void ensureWorker();
      return shell.initApp((name, payload) => {
        if (name === "auth-changed") {
          onAuthUserChanged((payload as PlatformEvents["auth-changed"]).user?.id ?? null);
        }
        bus.emit(name, payload);
      });
    },

    showMainWindow: () => shell.showMainWindow(),
    getWindowControls: () => shell.getWindowControls(),

    async onEvent<K extends PlatformEventName>(
      name: K,
      handler: (payload: PlatformEvents[K]) => void,
    ) {
      const unsubBus = bus.on(name, handler);
      const unsubShell = await shell.subscribeShellEvent(name, (payload) => {
        if (name === "auth-changed") {
          onAuthUserChanged((payload as PlatformEvents["auth-changed"]).user?.id ?? null);
        }
        handler(payload);
      });
      return () => {
        unsubBus();
        unsubShell();
      };
    },

    async getAuthUser() {
      const user = await shell.getAuthUser();
      onAuthUserChanged(user?.id ?? null);
      return user;
    },

    signInWithGoogle: () => shell.signInWithGoogle(),

    async signOutAuth() {
      onAuthUserChanged(null);
      await shell.signOutAuth();
    },

    getBootstrap: () => withCloud((w) => w.bootstrap()),
    getBudget: () => withCloud((w) => w.budget()),

    async setWorkspace(path) {
      const trimmed = path.trim();
      const w = await ensureWorker();
      if (trimmed === "cloud://scratch" || (shell.isWeb && (!trimmed || trimmed === "scratch"))) {
        if (
          activeWorkspace?.kind !== "cloud" ||
          activeWorkspace.project.workspace !== "cloud://scratch"
        ) {
          await w.sessionReset();
          clearMediaCacheInternal();
        }
        activeWorkspace = { kind: "cloud", project: SCRATCH_CLOUD_PROJECT };
        return "cloud://scratch";
      }
      if (shell.isWeb) {
        throw new Error("Local workspaces are only available in Orch Desktop.");
      }
      const resolved = await shell.resolveLocalDir(
        !trimmed || trimmed === "local://scratch" || trimmed === "scratch" ? "" : trimmed,
      );
      if (activeWorkspace?.kind !== "local" || activeWorkspace.path !== resolved) {
        await w.sessionReset();
        clearMediaCacheInternal();
      }
      activeWorkspace = { kind: "local", path: resolved };
      return resolved;
    },

    async createLocalWorkspace(parentDir, folderName, initGit) {
      const created = await shell.createLocalWorkspace(parentDir, folderName, initGit);
      const w = await ensureWorker();
      await w.sessionReset();
      clearMediaCacheInternal();
      activeWorkspace = { kind: "local", path: created };
      return created;
    },

    async activateCloudProject(project) {
      if (activeWorkspace?.kind !== "cloud" || activeWorkspace.project.id !== project.id) {
        const w = await ensureWorker();
        await w.sessionReset();
        clearMediaCacheInternal();
      }
      activeWorkspace = { kind: "cloud", project };
    },

    listCloudProjects: () => withCloud((w) => w.projectsList("cloud")),

    async createCloudProject(name, path, repoUrl) {
      const project = await withCloud((w) => w.projectCreate("cloud", name, path, repoUrl));
      activeWorkspace = { kind: "cloud", project };
      return project;
    },

    async deleteCloudProject(projectId, workspaceUri) {
      await withCloud((w) => w.projectDelete("cloud", projectId));
      if (activeWorkspace?.kind === "cloud" && activeWorkspace.project.workspace === workspaceUri) {
        activeWorkspace = null;
        await ensureActiveWorkspace();
      }
      bus.emit("sessions-updated", undefined);
    },

    async deleteLocalWorkspace(workspacePath) {
      if (shell.isWeb) return;
      const w = await ensureWorker();
      const canonical = await shell.resolveLocalDir(workspacePath).catch(() => workspacePath);
      const projects = await w.projectsList("local").catch(() => []);
      for (const p of projects) {
        if (p.workspace === canonical || p.repoDir === canonical) {
          await w.projectDelete("local", p.id).catch(() => {});
        }
      }
      const sessions = await w.sessionsList("local", canonical, 200, null).catch(() => ({
        items: [],
        nextCursor: null,
      }));
      for (const s of sessions.items) {
        await w.sessionDelete("local", s.id).catch(() => {});
      }
      if (activeWorkspace?.kind === "local" && activeWorkspace.path === canonical) {
        activeWorkspace = null;
        await ensureActiveWorkspace();
      }
      bus.emit("sessions-updated", undefined);
    },

    pickDirectory: () => shell.pickDirectory(),

    async listSessionsForWorkspace(workspacePath, limit, cursor) {
      const target = targetForWorkspace(workspacePath);
      return withTarget(target, (w) => w.sessionsList(target, workspacePath, limit, cursor ?? null));
    },

    async resetSession() {
      const w = await ensureWorker();
      return w.sessionReset();
    },

    async loadSession(sessionId, limit) {
      const { target } = await activeTarget();
      const clamped = Math.max(1, Math.min(200, limit || 50));
      return withTarget(target, (w) => w.sessionLoad(target, sessionId, clamped));
    },

    async loadEarlierSession(sessionId, limit) {
      const { target } = await activeTarget();
      const clamped = Math.max(1, Math.min(200, limit || 50));
      return withTarget(target, (w) => w.sessionLoadEarlier(target, sessionId, clamped));
    },

    async clearSession(sessionId) {
      const { target } = await activeTarget();
      await withTarget(target, (w) => w.sessionDelete(target, sessionId));
    },

    async getUserPref(key, scoped = false) {
      try {
        return localStorage.getItem(prefStorageKey(key, scoped));
      } catch {
        return null;
      }
    },

    async setUserPref(key, value, scoped = false) {
      try {
        localStorage.setItem(prefStorageKey(key, scoped), value);
      } catch {
      }
    },

    async startChat(sessionId, model, prompt, attachments, thinkingEffort, onEvent) {
      const { target, workspaceUri } = await activeTarget();
      const runId = crypto.randomUUID();
      const forward = wrapPatchForwarder(onEvent);

      await withTarget(target, async (w) => {
        const uploadedBlobs: BlobRef[] = [];
        for (const att of attachments) {
          let buf: ArrayBuffer;
          let mime: string;
          if (att.file) {
            buf = await att.file.arrayBuffer();
            mime = att.file.type || "application/octet-stream";
          } else if (att.path) {
            const loaded = await shell.readLocalFileBytes(att.path);
            buf = loaded.bytes.slice().buffer;
            mime = loaded.mimeType || "application/octet-stream";
          } else {
            continue;
          }
          const blob = await w.blobUpload(target, buf, mime, att.name);
          if (att.previewUrl && att.isImage) {
            mediaUrlCache.set(`blob:${target}:${blob.blobId}`, att.previewUrl);
          }
          uploadedBlobs.push(blob);
        }

        const optimisticViews: AttachmentView[] = uploadedBlobs.map((b) => ({
          name: b.name,
          path: null,
          blobId: b.blobId,
          mimeType: b.mimeType,
          sizeBytes: b.sizeBytes,
          width: b.width ?? null,
          height: b.height ?? null,
          lineRange: null,
          isImage: b.mimeType.startsWith("image/"),
        }));

        for (const patch of await w.beginOptimisticTurn(runId, prompt, optimisticViews)) {
          forward(patch);
        }
        bus.emit("sessions-updated", undefined);

        try {
          await w.chatSend(
            target,
            {
              sessionId,
              prompt,
              model,
              workspace: workspaceUri,
              attachments: uploadedBlobs,
              thinkingEffort,
              idempotencyKey: runId,
              platform: shell.platformTag,
            },
            forward,
            (msg) => {
              void w.setTailError(msg).then(forward);
            },
          );
        } finally {
          bus.emit("sessions-updated", undefined);
        }
      });
    },

    async streamCloudSession(sessionId, onEvent) {
      const { target } = await activeTarget();
      const forward = wrapPatchForwarder(onEvent);
      try {
        await withTarget(target, (w) =>
          w.chatFollow(target, sessionId, forward, (msg) => {
            void w.setTailError(msg).then(forward);
          }),
        );
      } finally {
        bus.emit("sessions-updated", undefined);
      }
    },

    async cancelChat(sessionId) {
      const { target } = await activeTarget();
      await withTarget(target, async (w) => {
        await w.stopSessionStream();
        await w.chatCancel(target, sessionId);
      });
    },

    async listWorkspaceFiles(query, limit) {
      const { target, ws, workspaceUri } = await activeTarget();
      const resp = await withTarget(target, (w) =>
        w.filesList(target, workspaceUri, query.trim(), limit),
      );
      if (ws.kind === "cloud") {
        return resp.files.map((f) => ({
          ...f,
          path: relativeCloudPath(ws.project.repoDir, f.path),
        }));
      }
      return resp.files as FileEntry[];
    },

    async listWorkspaceDir(path) {
      const { target, workspaceUri } = await activeTarget();
      return withTarget(target, (w) => w.filesTree(target, workspaceUri, path));
    },

    async readTextFile(path) {
      const { target, ws, workspaceUri } = await activeTarget();
      const reqPath = ws.kind === "cloud" ? absoluteCloudPath(ws.project.repoDir, path) : path;
      const res = await withTarget(target, (w) => w.fileReadText(target, workspaceUri, reqPath));
      return ws.kind === "cloud"
        ? { ...res, path: relativeCloudPath(ws.project.repoDir, res.path) }
        : res;
    },

    async readBinaryFile(path) {
      const { target, ws, workspaceUri } = await activeTarget();
      const reqPath = ws.kind === "cloud" ? absoluteCloudPath(ws.project.repoDir, path) : path;
      return withTarget(target, (w) => w.fileReadBinary(target, workspaceUri, reqPath));
    },

    localFileUrl: (path) => shell.localFileUrl(path),

    syncBlobImageUrl(blobId) {
      const suffix = `:${blobId}`;
      for (const [k, v] of mediaUrlCache.entries()) {
        if (k.startsWith("blob:") && k.endsWith(suffix)) return v;
      }
      return null;
    },

    async resolveBlobImageUrl(blobId) {
      const { target } = await activeTarget();
      return fetchObjectUrl(`blob:${target}:${blobId}`, () =>
        withTarget(target, (w) => w.blobDownload(target, blobId)),
      );
    },

    syncWorkspaceImageUrl(path, version, epochNum) {
      const keyPrefix = activeWorkspace
        ? activeWorkspace.kind === "cloud"
          ? activeWorkspace.project.workspace
          : activeWorkspace.path
        : "";
      return mediaUrlCache.get(`file:${keyPrefix}:${path}:${epochNum}-${version}`) ?? null;
    },

    async resolveWorkspaceImageUrl(path, version, epochNum) {
      const { target, ws, workspaceUri } = await activeTarget();
      const reqPath = ws.kind === "cloud" ? absoluteCloudPath(ws.project.repoDir, path) : path;
      return fetchObjectUrl(`file:${workspaceUri}:${path}:${epochNum}-${version}`, () =>
        withTarget(target, (w) => w.fileReadBinary(target, workspaceUri, reqPath)),
      );
    },

    clearMediaCache: clearMediaCacheInternal,

    pickAttachmentFiles: (options) => shell.pickAttachmentFiles(options),
    onAttachmentDrop: (handler) => shell.onAttachmentDrop(handler),

    async startDictation(onEvent) {
      const w = await ensureWorker();
      await shell.startDictation(onEvent, {
        async start(cb: (evt: DictationEvent) => void) {
          await syncCloudToken(w, false);
          await w.dictationStart("en-US", (ev) => {
            if (ev) cb(ev);
          });
        },
        pushPcm: (pcm) => w.dictationPushPcm(pcm),
        stop: () => w.dictationStop(),
        cancel: () => w.dictationCancel(),
      });
    },

    stopDictation: () => shell.stopDictation(),

    async terminalOpen(id, cols, rows, onEvent) {
      const { target, workspaceUri } = await activeTarget();
      await withTarget(target, (w) =>
        w.terminalOpen(target, id, workspaceUri, Math.max(1, cols), Math.max(1, rows), onEvent),
      );
    },

    async terminalWrite(id, data) {
      const w = await ensureWorker();
      await w.terminalWrite(id, data);
    },

    async terminalResize(id, cols, rows) {
      const w = await ensureWorker();
      await w.terminalResize(id, cols, rows);
    },

    async terminalClose(id) {
      const w = await ensureWorker();
      await w.terminalClose(id);
    },

    listConnectors: () => withCloud((w) => w.connectorsList()),

    async connectConnector(connectorId) {
      const redirectUrl = await withCloud((w) =>
        w.connectorConnect(connectorId, shell.platformTag),
      );
      await shell.openConnectorOAuth(redirectUrl);
    },

    disconnectConnector: (connectorId) => withCloud((w) => w.connectorDisconnect(connectorId)),

    openExternal: (url) => shell.openExternal(url),
    updater: shell.updater,
    reportError: (message, kind) => shell.reportError(message, kind),
  };
}
