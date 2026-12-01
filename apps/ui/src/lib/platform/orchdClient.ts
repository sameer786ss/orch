import { fetchEventSource } from "@microsoft/fetch-event-source";
import type {
  AttachmentView,
  BlobRef,
  BootstrapResponse,
  BudgetDto,
  CloudDirListing,
  CloudFileContent,
  CloudProjectDto,
  SessionPageResponse,
  SessionPatch,
  SessionRecordPage,
  SessionStreamEvent,
  UserEvent,
} from "../generated";
import { normalizePath } from "../utils";
import type {
  ConnectorDto,
  FileEntry,
  PlatformAdapter,
  PlatformEventName,
  PlatformEvents,
  PlatformShell,
} from "./types";
import { ensureWasmReady, SessionEpoch, WasmReducer } from "./wasmReducer";

const STREAM_IDLE_MS = 65_000;
const USER_EVENTS_IDLE_MS = 75_000;
const MAX_FOLLOW_RECONNECTS = 6;
const CLOUD_WORKSPACE_PREFIX = "cloud://";

interface ConnectorCatalogEntryWire {
  id: string;
  name: string;
  description: string;
  category: string;
  iconUrl?: string | null;
  toolCount?: number;
}

interface ConnectorAccountWire {
  id: string;
  toolkit: string;
  status: string;
}

interface CloudFileListWire {
  files: Array<{ path: string; name: string }>;
  truncated: boolean;
}

interface RedirectUrlWire {
  redirectUrl: string;
}

interface TerminalTicketWire {
  ticket: string;
}

interface Endpoint {
  baseUrl: string;
  getToken: (forceRefresh?: boolean) => Promise<string>;
}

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

class ApiHttpError extends Error {
  status: number;
  code: string | null;
  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "ApiHttpError";
    this.status = status;
    this.code = code;
  }
}

class FatalStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalStreamError";
  }
}

class TypedEventBus {
  private listeners = new Map<PlatformEventName, Set<(payload: never) => void>>();

  on<K extends PlatformEventName>(
    name: K,
    handler: (payload: PlatformEvents[K]) => void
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

function toWsBase(httpBase: string): string {
  if (httpBase.startsWith("https://")) return `wss://${httpBase.slice("https://".length)}`;
  if (httpBase.startsWith("http://")) return `ws://${httpBase.slice("http://".length)}`;
  return httpBase;
}

async function parseApiError(resp: Response): Promise<ApiHttpError> {
  const text = await resp.text().catch(() => "");
  try {
    const parsed = JSON.parse(text) as { error?: string; message?: string; code?: string };
    return new ApiHttpError(
      resp.status,
      parsed.code ?? null,
      parsed.error?.trim() || parsed.message?.trim() || `HTTP ${resp.status}`
    );
  } catch {
    return new ApiHttpError(resp.status, null, text.trim() || `HTTP ${resp.status}`);
  }
}

export function createOrchdPlatform(shell: PlatformShell): PlatformAdapter {
  const bus = new TypedEventBus();
  const epoch = new SessionEpoch();
  const reducer = new WasmReducer();

  let activeWorkspace: ActiveWorkspace | null = null;
  let activeChatAbort: AbortController | null = null;
  let cloudEventsAbort: AbortController | null = null;
  let localEventsAbort: AbortController | null = null;
  let activeUserId: string | null = null;

  const mediaUrlCache = new Map<string, string>();
  const mediaInFlight = new Map<string, Promise<string | null>>();

  const terminals = new Map<
    string,
    {
      ws: WebSocket | null;
      closed: boolean;
      pendingInput: string[];
      pendingResize: { cols: number; rows: number } | null;
    }
  >();

  async function gatewayEndpoint(): Promise<Endpoint> {
    const baseUrl = await shell.getGatewayBaseUrl();
    return { baseUrl, getToken: (force) => shell.getGatewayToken(force) };
  }

  async function cloudOrchdEndpoint(): Promise<Endpoint> {
    const gw = await gatewayEndpoint();
    return { baseUrl: `${gw.baseUrl}/cloud`, getToken: gw.getToken };
  }

  async function localOrchdEndpoint(): Promise<Endpoint> {
    const info = await shell.getLocalOrchd();
    if (!info) throw new Error("Local runtime is only available in Orch Desktop.");
    return { baseUrl: info.baseUrl.replace(/\/+$/, ""), getToken: async () => info.token };
  }

  async function endpointForWorkspace(workspacePath: string): Promise<Endpoint> {
    return workspacePath.trim().startsWith(CLOUD_WORKSPACE_PREFIX) || shell.isWeb
      ? cloudOrchdEndpoint()
      : localOrchdEndpoint();
  }

  async function ensureActiveWorkspace(): Promise<ActiveWorkspace> {
    if (activeWorkspace) return activeWorkspace;
    if (shell.isWeb) {
      activeWorkspace = { kind: "cloud", project: SCRATCH_CLOUD_PROJECT };
      return activeWorkspace;
    }
    const info = await shell.getLocalOrchd();
    if (info) {
      activeWorkspace = { kind: "local", path: info.scratchDir };
      return activeWorkspace;
    }
    activeWorkspace = { kind: "cloud", project: SCRATCH_CLOUD_PROJECT };
    return activeWorkspace;
  }

  async function activeOrchd(): Promise<{ endpoint: Endpoint; ws: ActiveWorkspace; workspaceUri: string }> {
    const ws = await ensureActiveWorkspace();
    if (ws.kind === "cloud") {
      return { endpoint: await cloudOrchdEndpoint(), ws, workspaceUri: ws.project.workspace };
    }
    return { endpoint: await localOrchdEndpoint(), ws, workspaceUri: ws.path };
  }

  async function endpointFetch(
    ep: Endpoint,
    path: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const exec = async (forceRefresh: boolean) => {
      const token = await ep.getToken(forceRefresh);
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${token}`);
      return fetch(`${ep.baseUrl}${path}`, { ...init, headers });
    };
    let resp = await exec(false);
    if (resp.status === 401) resp = await exec(true);
    if (!resp.ok) throw await parseApiError(resp);
    return resp;
  }

  async function getJson<T>(
    ep: Endpoint,
    path: string,
    query?: Record<string, string | number | undefined>
  ): Promise<T> {
    const url = new URL(`${ep.baseUrl}${path}`);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
      }
    }
    const basePathLen = new URL(ep.baseUrl).pathname.replace(/\/+$/, "").length;
    const rel = `${url.pathname.slice(basePathLen)}${url.search}`;
    const resp = await endpointFetch(ep, rel);
    return (await resp.json()) as T;
  }

  async function postJson<T>(ep: Endpoint, path: string, body?: unknown): Promise<T> {
    const resp = await endpointFetch(ep, path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return (await resp.json()) as T;
  }

  async function deleteOk(ep: Endpoint, path: string): Promise<void> {
    await endpointFetch(ep, path, { method: "DELETE" });
  }

  function clearMediaCacheInternal() {
    for (const url of mediaUrlCache.values()) URL.revokeObjectURL(url);
    mediaUrlCache.clear();
    mediaInFlight.clear();
  }

  async function fetchObjectUrl(
    cacheKey: string,
    ep: Endpoint,
    path: string
  ): Promise<string | null> {
    const cached = mediaUrlCache.get(cacheKey);
    if (cached) return cached;
    const inflight = mediaInFlight.get(cacheKey);
    if (inflight) return inflight;
    const promise = (async () => {
      try {
        const resp = await endpointFetch(ep, path);
        const objectUrl = URL.createObjectURL(await resp.blob());
        mediaUrlCache.set(cacheKey, objectUrl);
        return objectUrl;
      } catch {
        return null;
      } finally {
        mediaInFlight.delete(cacheKey);
      }
    })();
    mediaInFlight.set(cacheKey, promise);
    return promise;
  }

  function applyStreamEvent(
    ev: SessionStreamEvent,
    rawJson: string,
    runEpoch: number,
    onPatch: (patch: SessionPatch) => void
  ): boolean {
    if (!epoch.isCurrent(runEpoch)) return false;
    if (ev.type === "delta" && ev.event.type === "fileWritten") {
      bus.emit("file-written", { path: ev.event.path });
    }
    const outcome = reducer.applyStreamEventJsonSync(rawJson);
    for (const patch of outcome.patches) onPatch(patch);
    return outcome.needsResync;
  }

  async function drainSseStream(
    ep: Endpoint,
    path: string,
    init: { method: "GET" | "POST"; body?: string; signal: AbortSignal },
    cursorRef: { seq: number },
    onStreamEvent: (ev: SessionStreamEvent, rawJson: string) => boolean
  ): Promise<boolean> {
    await ensureWasmReady();
    const token = await ep.getToken(false);
    let completed = false;
    let needsResync = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const localAbort = new AbortController();

    const resetIdle = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => localAbort.abort(new Error("stream timed out")), STREAM_IDLE_MS);
    };
    const onParentAbort = () => localAbort.abort(init.signal.reason);
    init.signal.addEventListener("abort", onParentAbort, { once: true });

    try {
      resetIdle();
      await fetchEventSource(`${ep.baseUrl}${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "text/event-stream",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        body: init.body,
        signal: localAbort.signal,
        openWhenHidden: true,
        async onopen(resp) {
          resetIdle();
          if (!resp.ok) throw new FatalStreamError((await parseApiError(resp)).message);
        },
        onmessage(msg) {
          resetIdle();
          const trimmed = msg.data.trim();
          if (!trimmed) return;
          let parsed: SessionStreamEvent;
          try {
            parsed = JSON.parse(trimmed) as SessionStreamEvent;
          } catch {
            return;
          }
          if (parsed.type === "heartbeat") return;
          if (parsed.type === "entry") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.record.seq);
          } else if (parsed.type === "liveSnapshot") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.snapshot.baseSeq);
          } else if (parsed.type === "delta") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.baseSeq);
          } else if (parsed.type === "turnCommitted") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.lastSeq);
          } else if (parsed.type === "done") {
            cursorRef.seq = Math.max(cursorRef.seq, parsed.lastSeq);
            completed = true;
            onStreamEvent(parsed, trimmed);
            localAbort.abort();
            return;
          }
          needsResync = onStreamEvent(parsed, trimmed);
          if (needsResync) localAbort.abort();
        },
        onerror(err) {
          throw err;
        },
      });
    } catch (err) {
      if (init.signal.aborted) return true;
      if (completed || needsResync) return completed;
      throw err;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      init.signal.removeEventListener("abort", onParentAbort);
    }
    return completed;
  }

  async function followSessionStream(
    ep: Endpoint,
    sessionId: string,
    afterSeq: number,
    signal: AbortSignal,
    runEpoch: number,
    onPatch: (patch: SessionPatch) => void
  ): Promise<void> {
    const cursorRef = { seq: Math.max(0, afterSeq) };
    let attempt = 0;
    while (!signal.aborted && epoch.isCurrent(runEpoch)) {
      try {
        const done = await drainSseStream(
          ep,
          `/sessions/${encodeURIComponent(sessionId)}/stream?afterSeq=${cursorRef.seq}`,
          { method: "GET", signal },
          cursorRef,
          (ev, raw) => applyStreamEvent(ev, raw, runEpoch, onPatch)
        );
        attempt = 0;
        if (done) return;
      } catch (err) {
        if (signal.aborted || !epoch.isCurrent(runEpoch)) return;
        if (err instanceof FatalStreamError) throw err;
        attempt += 1;
        if (attempt > MAX_FOLLOW_RECONNECTS) throw err;
      }
      const backoffMs = Math.min(8000, 500 << Math.min(4, attempt));
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, backoffMs);
        signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
      });
    }
  }

  function runEventsLoop(
    getEndpoint: () => Promise<Endpoint>,
    controller: AbortController,
    emitCloudEvent: (ev: UserEvent) => void
  ) {
    void (async () => {
      let backoffMs = 1000;
      let lastSeq = 0;
      let connectedOnce = false;
      while (!controller.signal.aborted) {
        let ep: Endpoint;
        let token: string;
        try {
          ep = await getEndpoint();
          token = await ep.getToken(false);
        } catch {
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        const localAbort = new AbortController();
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        const resetIdle = () => {
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => localAbort.abort(), USER_EVENTS_IDLE_MS);
        };
        const onOuter = () => localAbort.abort();
        controller.signal.addEventListener("abort", onOuter, { once: true });
        try {
          resetIdle();
          await fetchEventSource(`${ep.baseUrl}/events`, {
            method: "GET",
            headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
            signal: localAbort.signal,
            openWhenHidden: true,
            async onopen(resp) {
              resetIdle();
              if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
              backoffMs = 1000;
              if (connectedOnce) {
                emitCloudEvent({ type: "resyncRequired", seq: lastSeq, reason: "reconnected" });
              }
              connectedOnce = true;
            },
            onmessage(msg) {
              resetIdle();
              const trimmed = msg.data.trim();
              if (!trimmed) return;
              try {
                const ev = JSON.parse(trimmed) as UserEvent;
                if (ev.type === "heartbeat") return;
                if ("seq" in ev && typeof ev.seq === "number") {
                  if (lastSeq > 0 && ev.seq > lastSeq + 1) {
                    emitCloudEvent({ type: "resyncRequired", seq: ev.seq, reason: "sequence_gap" });
                  }
                  lastSeq = Math.max(lastSeq, ev.seq);
                }
                emitCloudEvent(ev);
              } catch {
              }
            },
            onerror(err) {
              throw err;
            },
          });
        } catch {
        } finally {
          if (idleTimer) clearTimeout(idleTimer);
          controller.signal.removeEventListener("abort", onOuter);
        }
        if (controller.signal.aborted) break;
        await new Promise((r) => setTimeout(r, backoffMs));
        backoffMs = Math.min(30_000, backoffMs * 2);
      }
    })();
  }

  function stopEventLoops() {
    cloudEventsAbort?.abort();
    cloudEventsAbort = null;
    localEventsAbort?.abort();
    localEventsAbort = null;
  }

  function startEventLoops() {
    stopEventLoops();
    const cloudCtrl = new AbortController();
    cloudEventsAbort = cloudCtrl;
    runEventsLoop(cloudOrchdEndpoint, cloudCtrl, (ev) => bus.emit("cloud-event", ev));
    if (!shell.isWeb) {
      const localCtrl = new AbortController();
      localEventsAbort = localCtrl;
      runEventsLoop(localOrchdEndpoint, localCtrl, (ev) => {
        if (ev.type === "sessionChanged" || ev.type === "sessionDeleted") {
          bus.emit("sessions-updated", undefined);
        }
        bus.emit("cloud-event", ev);
      });
    }
  }

  function onAuthUserChanged(uid: string | null) {
    if (uid === activeUserId) return;
    activeUserId = uid;
    if (uid) {
      startEventLoops();
    } else {
      stopEventLoops();
      activeChatAbort?.abort();
      activeWorkspace = null;
      void reducer.reset();
      clearMediaCacheInternal();
    }
  }

  function prefStorageKey(key: string, scoped = false): string {
    const uid = activeUserId || shell.getCurrentUserId() || "anon";
    return scoped ? `orch:pref:${uid}:${key}` : `orch:pref:${key}`;
  }

  return {
    isWeb: shell.isWeb,

    initApp() {
      void ensureWasmReady();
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
      handler: (payload: PlatformEvents[K]) => void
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

    getBootstrap: async () => getJson<BootstrapResponse>(await gatewayEndpoint(), "/bootstrap"),
    getBudget: async () => getJson<BudgetDto>(await gatewayEndpoint(), "/budget"),

    async setWorkspace(path) {
      const trimmed = path.trim();
      if (trimmed === "cloud://scratch" || (shell.isWeb && (!trimmed || trimmed === "scratch"))) {
        if (activeWorkspace?.kind !== "cloud" || activeWorkspace.project.workspace !== "cloud://scratch") {
          activeChatAbort?.abort();
          await reducer.reset();
          clearMediaCacheInternal();
        }
        activeWorkspace = { kind: "cloud", project: SCRATCH_CLOUD_PROJECT };
        return "cloud://scratch";
      }
      if (shell.isWeb) {
        throw new Error("Local workspaces are only available in Orch Desktop.");
      }
      const resolved = await shell.resolveLocalDir(
        !trimmed || trimmed === "local://scratch" || trimmed === "scratch" ? "" : trimmed
      );
      if (activeWorkspace?.kind !== "local" || activeWorkspace.path !== resolved) {
        activeChatAbort?.abort();
        await reducer.reset();
        clearMediaCacheInternal();
      }
      activeWorkspace = { kind: "local", path: resolved };
      return resolved;
    },

    async createLocalWorkspace(parentDir, folderName, initGit) {
      const created = await shell.createLocalWorkspace(parentDir, folderName, initGit);
      activeChatAbort?.abort();
      await reducer.reset();
      clearMediaCacheInternal();
      activeWorkspace = { kind: "local", path: created };
      return created;
    },

    async activateCloudProject(project) {
      if (activeWorkspace?.kind !== "cloud" || activeWorkspace.project.id !== project.id) {
        activeChatAbort?.abort();
        await reducer.reset();
        clearMediaCacheInternal();
      }
      activeWorkspace = { kind: "cloud", project };
    },

    listCloudProjects: async () =>
      getJson<CloudProjectDto[]>(await cloudOrchdEndpoint(), "/projects"),

    async createCloudProject(name, path, repoUrl) {
      const project = await postJson<CloudProjectDto>(await cloudOrchdEndpoint(), "/projects", {
        name,
        path,
        repoUrl,
      });
      activeWorkspace = { kind: "cloud", project };
      return project;
    },

    async deleteCloudProject(projectId, workspaceUri) {
      await deleteOk(await cloudOrchdEndpoint(), `/projects/${encodeURIComponent(projectId)}`);
      if (activeWorkspace?.kind === "cloud" && activeWorkspace.project.workspace === workspaceUri) {
        activeWorkspace = null;
        await ensureActiveWorkspace();
      }
      bus.emit("sessions-updated", undefined);
    },

    async deleteLocalWorkspace(workspacePath) {
      if (shell.isWeb) return;
      const ep = await localOrchdEndpoint();
      const canonical = await shell.resolveLocalDir(workspacePath).catch(() => workspacePath);
      const projects = await getJson<CloudProjectDto[]>(ep, "/projects").catch(() => []);
      for (const p of projects) {
        if (p.workspace === canonical || p.repoDir === canonical) {
          await deleteOk(ep, `/projects/${encodeURIComponent(p.id)}`).catch(() => {});
        }
      }
      const sessions = await getJson<SessionPageResponse>(ep, "/sessions", {
        workspace: canonical,
        limit: 200,
      }).catch(() => ({ items: [], nextCursor: null }));
      for (const s of sessions.items) {
        await deleteOk(ep, `/sessions/${encodeURIComponent(s.id)}`).catch(() => {});
      }
      if (activeWorkspace?.kind === "local" && activeWorkspace.path === canonical) {
        activeWorkspace = null;
        await ensureActiveWorkspace();
      }
      bus.emit("sessions-updated", undefined);
    },

    pickDirectory: () => shell.pickDirectory(),

    async listSessionsForWorkspace(workspacePath, limit, cursor) {
      const ep = await endpointForWorkspace(workspacePath);
      return getJson<SessionPageResponse>(ep, "/sessions", {
        workspace: workspacePath,
        limit,
        cursor: cursor ?? undefined,
      });
    },

    async resetSession() {
      activeChatAbort?.abort();
      epoch.next();
      return reducer.reset();
    },

    async loadSession(sessionId, limit) {
      activeChatAbort?.abort();
      const runEpoch = epoch.next();
      const { endpoint } = await activeOrchd();
      const page = await getJson<SessionRecordPage>(
        endpoint,
        `/sessions/${encodeURIComponent(sessionId)}/history`,
        { limit: Math.max(1, Math.min(200, limit || 50)) }
      );
      return epoch.isCurrent(runEpoch)
        ? reducer.loadPage(sessionId, page.records, page.hasMore, page.earliestSeq)
        : reducer.resetPatch();
    },

    async loadEarlierSession(sessionId, limit) {
      const runEpoch = epoch.current();
      const before = reducer.earliestSeq;
      if (before === null) {
        return { type: "historyPrepended", messages: [], hasMore: false, earliestSeq: null };
      }
      const { endpoint } = await activeOrchd();
      const page = await getJson<SessionRecordPage>(
        endpoint,
        `/sessions/${encodeURIComponent(sessionId)}/history`,
        { limit: Math.max(1, Math.min(200, limit || 50)), before }
      );
      if (epoch.isCurrent(runEpoch)) {
        return reducer.prependPage(page.records, page.hasMore, page.earliestSeq);
      }
      return {
        type: "historyPrepended",
        messages: [],
        hasMore: reducer.hasMore,
        earliestSeq: reducer.earliestSeq,
      };
    },

    async clearSession(sessionId) {
      const { endpoint } = await activeOrchd();
      await deleteOk(endpoint, `/sessions/${encodeURIComponent(sessionId)}`);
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
      await ensureWasmReady();
      const { endpoint, workspaceUri } = await activeOrchd();
      const runId = crypto.randomUUID();
      const runEpoch = epoch.current();
      activeChatAbort?.abort();
      const controller = new AbortController();
      activeChatAbort = controller;

      const uploadedBlobs: BlobRef[] = [];
      for (const att of attachments) {
        let body: BodyInit;
        let mime: string;
        if (att.file) {
          body = att.file;
          mime = att.file.type || "application/octet-stream";
        } else if (att.path) {
          const loaded = await shell.readLocalFileBytes(att.path);
          body = loaded.bytes.slice().buffer;
          mime = loaded.mimeType || "application/octet-stream";
        } else {
          continue;
        }
        const resp = await endpointFetch(endpoint, `/blobs?name=${encodeURIComponent(att.name)}`, {
          method: "POST",
          headers: { "Content-Type": mime },
          body,
          signal: controller.signal,
        });
        const blob = (await resp.json()) as BlobRef;
        if (att.previewUrl && att.isImage) {
          mediaUrlCache.set(`blob:${endpoint.baseUrl}:${blob.blobId}`, att.previewUrl);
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

      const afterSeq = reducer.lastSeq;
      for (const patch of await reducer.beginOptimisticTurn(runId, prompt, optimisticViews)) {
        onEvent(patch);
      }
      bus.emit("sessions-updated", undefined);

      const cursorRef = { seq: Math.max(0, afterSeq) };
      const body = JSON.stringify({
        sessionId,
        prompt,
        model,
        workspace: workspaceUri,
        attachments: uploadedBlobs,
        thinkingEffort,
        idempotencyKey: runId,
        platform: shell.platformTag,
      });

      try {
        const done = await drainSseStream(
          endpoint,
          "/chat/stream",
          { method: "POST", body, signal: controller.signal },
          cursorRef,
          (ev, raw) => applyStreamEvent(ev, raw, runEpoch, onEvent)
        );
        if (!done && !controller.signal.aborted && epoch.isCurrent(runEpoch)) {
          await followSessionStream(endpoint, sessionId, cursorRef.seq, controller.signal, runEpoch, onEvent);
        }
      } catch (err) {
        if (!controller.signal.aborted && epoch.isCurrent(runEpoch)) {
          const msg = err instanceof Error ? err.message : String(err);
          onEvent(await reducer.setTailError(msg));
          const doneOutcome = await reducer.applyStreamEvent({
            type: "done",
            lastSeq: reducer.lastSeq,
            running: false,
          });
          for (const p of doneOutcome.patches) onEvent(p);
          throw err;
        }
      } finally {
        if (activeChatAbort === controller) activeChatAbort = null;
        bus.emit("sessions-updated", undefined);
      }
    },

    async streamCloudSession(sessionId, onEvent) {
      await ensureWasmReady();
      const { endpoint } = await activeOrchd();
      const runEpoch = epoch.current();
      activeChatAbort?.abort();
      const controller = new AbortController();
      activeChatAbort = controller;
      const afterSeq = reducer.lastSeq;
      try {
        await followSessionStream(endpoint, sessionId, afterSeq, controller.signal, runEpoch, onEvent);
      } catch (err) {
        if (!controller.signal.aborted && epoch.isCurrent(runEpoch)) {
          const msg = err instanceof Error ? err.message : String(err);
          onEvent(await reducer.setTailError(msg));
          const doneOutcome = await reducer.applyStreamEvent({
            type: "done",
            lastSeq: reducer.lastSeq,
            running: false,
          });
          for (const p of doneOutcome.patches) onEvent(p);
        }
      } finally {
        if (activeChatAbort === controller) activeChatAbort = null;
        bus.emit("sessions-updated", undefined);
      }
    },

    async cancelChat(sessionId) {
      activeChatAbort?.abort();
      const { endpoint } = await activeOrchd();
      await postJson(endpoint, "/chat/cancel", { sessionId });
    },

    async listWorkspaceFiles(query, limit) {
      const { endpoint, ws, workspaceUri } = await activeOrchd();
      const resp = await getJson<CloudFileListWire>(endpoint, "/files/list", {
        workspace: workspaceUri,
        query: query.trim() || undefined,
        limit,
      });
      if (ws.kind === "cloud") {
        return resp.files.map((f) => ({
          ...f,
          path: relativeCloudPath(ws.project.repoDir, f.path),
        }));
      }
      return resp.files as FileEntry[];
    },

    async listWorkspaceDir(path) {
      const { endpoint, workspaceUri } = await activeOrchd();
      return getJson<CloudDirListing>(endpoint, "/files/tree", {
        workspace: workspaceUri,
        path,
      });
    },

    async readTextFile(path) {
      const { endpoint, ws, workspaceUri } = await activeOrchd();
      const reqPath = ws.kind === "cloud" ? absoluteCloudPath(ws.project.repoDir, path) : path;
      const res = await getJson<CloudFileContent>(endpoint, "/files/text", {
        workspace: workspaceUri,
        path: reqPath,
      });
      return ws.kind === "cloud"
        ? { ...res, path: relativeCloudPath(ws.project.repoDir, res.path) }
        : res;
    },

    async readBinaryFile(path) {
      const { endpoint, ws, workspaceUri } = await activeOrchd();
      const reqPath = ws.kind === "cloud" ? absoluteCloudPath(ws.project.repoDir, path) : path;
      const qs = new URLSearchParams({ workspace: workspaceUri, path: reqPath });
      const resp = await endpointFetch(endpoint, `/files/binary?${qs.toString()}`);
      return resp.arrayBuffer();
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
      const { endpoint } = await activeOrchd();
      return fetchObjectUrl(
        `blob:${endpoint.baseUrl}:${blobId}`,
        endpoint,
        `/blobs/${encodeURIComponent(blobId)}`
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
      const { endpoint, ws, workspaceUri } = await activeOrchd();
      const reqPath = ws.kind === "cloud" ? absoluteCloudPath(ws.project.repoDir, path) : path;
      const qs = new URLSearchParams({ workspace: workspaceUri, path: reqPath });
      return fetchObjectUrl(
        `file:${workspaceUri}:${path}:${epochNum}-${version}`,
        endpoint,
        `/files/binary?${qs.toString()}`
      );
    },

    clearMediaCache: clearMediaCacheInternal,

    pickAttachmentFiles: (options) => shell.pickAttachmentFiles(options),
    onAttachmentDrop: (handler) => shell.onAttachmentDrop(handler),

    startDictation(onEvent) {
      return shell.startDictation(onEvent, async (blob) => {
        const resp = await endpointFetch(await gatewayEndpoint(), "/cloud/transcribe", {
          method: "POST",
          headers: { "Content-Type": blob.type || "audio/webm" },
          body: blob,
        });
        const data = (await resp.json()) as { text: string };
        return data.text ?? "";
      });
    },

    stopDictation: () => shell.stopDictation(),

    async terminalOpen(id, cols, rows, onEvent) {
      const { endpoint, workspaceUri } = await activeOrchd();
      const prev = terminals.get(id);
      if (prev) {
        prev.closed = true;
        prev.ws?.close();
      }
      const entry = {
        ws: null as WebSocket | null,
        closed: false,
        pendingInput: [] as string[],
        pendingResize: null as { cols: number; rows: number } | null,
      };
      terminals.set(id, entry);

      const { ticket } = await postJson<TerminalTicketWire>(endpoint, "/terminal/ticket");
      if (entry.closed) return;

      const url = new URL(`${toWsBase(endpoint.baseUrl)}/terminal`);
      url.searchParams.set("workspace", workspaceUri);
      url.searchParams.set("cols", String(Math.max(1, cols)));
      url.searchParams.set("rows", String(Math.max(1, rows)));
      url.searchParams.set("ticket", ticket);

      const encoder = new TextEncoder();
      const decoder = new TextDecoder();

      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(url.toString());
        ws.binaryType = "arraybuffer";
        entry.ws = ws;
        let opened = false;

        ws.onopen = () => {
          opened = true;
          if (entry.closed) {
            ws.close();
            resolve();
            return;
          }
          if (entry.pendingResize) {
            ws.send(JSON.stringify({ type: "resize", ...entry.pendingResize }));
            entry.pendingResize = null;
          }
          for (const chunk of entry.pendingInput.splice(0)) ws.send(encoder.encode(chunk));
          resolve();
        };

        ws.onmessage = (msg) => {
          if (entry.closed) return;
          if (msg.data instanceof ArrayBuffer) {
            const text = decoder.decode(msg.data, { stream: true });
            if (text) onEvent({ type: "data", data: text });
          } else if (typeof msg.data === "string") {
            try {
              const ctrl = JSON.parse(msg.data) as { type?: string };
              if (ctrl.type === "exit") onEvent({ type: "exit" });
            } catch {
            }
          }
        };

        ws.onerror = () => {
          if (!opened) reject(new Error("Could not connect to terminal."));
        };

        ws.onclose = () => {
          const tail = decoder.decode();
          if (tail && !entry.closed) onEvent({ type: "data", data: tail });
          if (!entry.closed) onEvent({ type: "exit" });
          if (terminals.get(id) === entry) terminals.delete(id);
          if (!opened) reject(new Error("Terminal connection closed."));
        };
      });
    },

    async terminalWrite(id, data) {
      const entry = terminals.get(id);
      if (!entry || entry.closed) throw new Error(`no terminal session: ${id}`);
      if (!entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
        entry.pendingInput.push(data);
        return;
      }
      entry.ws.send(new TextEncoder().encode(data));
    },

    async terminalResize(id, cols, rows) {
      const entry = terminals.get(id);
      if (!entry || entry.closed) return;
      if (!entry.ws || entry.ws.readyState !== WebSocket.OPEN) {
        entry.pendingResize = { cols, rows };
        return;
      }
      entry.ws.send(JSON.stringify({ type: "resize", cols, rows }));
    },

    async terminalClose(id) {
      const entry = terminals.get(id);
      if (!entry) return;
      entry.closed = true;
      terminals.delete(id);
      if (entry.ws) {
        if (entry.ws.readyState === WebSocket.OPEN) {
          entry.ws.send(JSON.stringify({ type: "close" }));
        }
        entry.ws.close();
      }
    },

    async listConnectors(): Promise<ConnectorDto[]> {
      const ep = await gatewayEndpoint();
      const [catalog, accountsResp] = await Promise.all([
        getJson<ConnectorCatalogEntryWire[]>(ep, "/composio/catalog"),
        getJson<{ accounts: ConnectorAccountWire[] }>(ep, "/composio/accounts"),
      ]);
      const connectedSet = new Set(
        accountsResp.accounts
          .filter((a) => a.status === "ACTIVE")
          .map((a) => a.toolkit.toLowerCase())
      );
      return catalog.map((entry) => ({
        id: entry.id,
        name: entry.name,
        description: entry.description,
        category: entry.category,
        iconUrl: entry.iconUrl ?? null,
        connected: connectedSet.has(entry.id.toLowerCase()),
        toolCount: entry.toolCount ?? 0,
      }));
    },

    async connectConnector(connectorId) {
      const ep = await gatewayEndpoint();
      const { redirectUrl } = await postJson<RedirectUrlWire>(ep, "/composio/connect", {
        toolkit: connectorId,
        platform: shell.platformTag,
      });
      await shell.openConnectorOAuth(redirectUrl);
    },

    async disconnectConnector(connectorId) {
      const ep = await gatewayEndpoint();
      const { accounts } = await getJson<{ accounts: ConnectorAccountWire[] }>(
        ep,
        "/composio/accounts"
      );
      const match = accounts.find(
        (a) => a.status === "ACTIVE" && a.toolkit.toLowerCase() === connectorId.toLowerCase()
      );
      if (!match) throw new Error(`${connectorId} is not connected.`);
      await deleteOk(ep, `/composio/accounts/${encodeURIComponent(match.id)}`);
    },

    openExternal: (url) => shell.openExternal(url),
    updater: shell.updater,
    reportError: (message, kind) => shell.reportError(message, kind),
  };
}
