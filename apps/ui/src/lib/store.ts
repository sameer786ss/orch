import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import type {
  ActiveTurnView,
  AttachmentView,
  BlobRef,
  BootstrapResponse,
  BudgetDto,
  ChatMessageView,
  ClientLimits,
  ModelInfo,
  SessionPageResponse,
  SessionStreamEvent,
  SessionSummary,
  TurnUsage,
  UserEvent,
} from "@orch/api-client";
import { useArtifactsStore } from "./artifacts";
import { IS_WEB } from "./env";
import { native, type PlatformAttachmentInput } from "./native";
import { SessionStreamReducer, type SessionPatch } from "./reducer";
import {
  apiFor,
  cloudApi,
  errorMessage,
  newId,
  openSseStream,
  queryClient,
  transportFetch,
  type OrchTarget,
} from "./transport";
import { useWorkspaceStore } from "./workspaces";

const SESSIONS_PAGE_SIZE = 50;
const ZERO_USAGE: TurnUsage = {
  contextTokens: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  reasoningTokens: 0,
};

function usageFrom(s: SessionSummary): TurnUsage {
  return {
    contextTokens: s.contextTokens,
    inputTokens: s.inputTokens,
    outputTokens: s.outputTokens,
    cachedTokens: s.cachedTokens,
    reasoningTokens: s.reasoningTokens,
  };
}

function showSession(s: ChatState, id: string, usage: TurnUsage) {
  s.currentSessionId = id;
  s.messages = [];
  s.optimisticUser = null;
  s.activeTurn = null;
  s.hasMoreMessages = false;
  s.lastSeq = 0;
  s.sessionTokens = usage;
  s.error = null;
}

function applySessionPatch(s: ChatState, sessionId: string, patch: SessionPatch) {
  if (patch.type === "historyPrepended") {
    if (s.currentSessionId === sessionId) {
      if (patch.messages.length > 0) s.messages = [...patch.messages, ...s.messages];
      s.hasMoreMessages = patch.hasMore;
    }
    return;
  }
  if (patch.type === "sessionReset") {
    if (patch.sessionId && patch.sessionId !== s.currentSessionId) return;
    s.messages = patch.messages;
    s.hasMoreMessages = patch.hasMore;
    s.lastSeq = patch.lastSeq;
    s.activeTurn = patch.activeTurn;
    s.streaming = Boolean(patch.activeTurn);
    if (patch.usage) s.sessionTokens = patch.usage;
    s.optimisticUser = null;
    s.error = null;
    return;
  }
  if (s.currentSessionId !== sessionId) return;
  switch (patch.type) {
    case "optimisticUserSet":
      s.optimisticUser = patch.message ?? null;
      break;
    case "activeTurnUpdated":
      s.activeTurn = patch.turn;
      s.streaming = true;
      if (patch.turn.usage) s.sessionTokens = patch.turn.usage;
      break;
    case "activeTextAppended": {
      const turn = s.activeTurn;
      if (!turn || turn.runId !== patch.runId) break;
      turn.rev = patch.rev;
      const items = turn.message.items;
      const target = items.find((item) => item.id === patch.itemId);
      if (target && (target.type === "text" || target.type === "reasoning")) {
        target.text += patch.delta;
      } else if (patch.isReasoning) {
        items.push({
          type: "reasoning",
          id: patch.itemId,
          text: patch.delta,
          active: true,
          durationSeconds: null,
        });
      } else {
        items.push({
          type: "text",
          id: patch.itemId,
          text: patch.delta,
          active: true,
        });
      }
      break;
    }
    case "turnCommitted":
      if (patch.messages.length > 0) s.messages.push(...patch.messages);
      s.optimisticUser = null;
      s.lastSeq = Math.max(s.lastSeq, patch.lastSeq);
      if (patch.usage) s.sessionTokens = patch.usage;
      if (!patch.stillStreaming) s.activeTurn = null;
      s.streaming = patch.stillStreaming;
      break;
    case "sessionError":
      s.error = patch.message;
      if (s.activeTurn) s.activeTurn.message.error = patch.message;
      break;
  }
}

interface ChatState {
  sessions: SessionSummary[];
  sessionsNextCursor: string | null;
  loadingMoreSessions: boolean;
  currentSessionId: string;
  messages: ChatMessageView[];
  optimisticUser: ChatMessageView | null;
  activeTurn: ActiveTurnView | null;
  hasMoreMessages: boolean;
  lastSeq: number;
  loadingEarlierMessages: boolean;
  streaming: boolean;
  streamingSessionId: string | null;
  sessionTokens: TurnUsage;
  models: ModelInfo[];
  selectedModel: ModelInfo | null;
  thinkingEffort: string;
  budget: BudgetDto | null;
  limits: ClientLimits | null;
  error: string | null;
  initialized: boolean;
}

interface ChatActions {
  hydrateBootstrap: (boot: BootstrapResponse) => void;
  initialize: () => Promise<void>;
  reloadForWorkspace: () => Promise<void>;
  reset: () => void;
  newChat: () => void;
  selectSession: (id: string) => Promise<void>;
  loadEarlierMessages: () => Promise<void>;
  loadMoreSessions: () => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  send: (prompt: string, attachments: PlatformAttachmentInput[]) => Promise<boolean>;
  followCloudSession: (id: string) => Promise<void>;
  handleCloudEvent: (event: Extract<UserEvent, { type: "sessionChanged" | "sessionDeleted" }>) => void;
  handleResyncRequired: () => Promise<void>;
  cancel: () => void;
  setSelectedModel: (id: string) => void;
  setThinkingEffort: (effort: string) => void;
  refreshSessions: () => Promise<void>;
  refreshBudget: () => Promise<void>;
  dismissError: () => void;
}

const INITIAL_STATE: ChatState = {
  sessions: [],
  sessionsNextCursor: null,
  loadingMoreSessions: false,
  currentSessionId: newId(),
  messages: [],
  optimisticUser: null,
  activeTurn: null,
  hasMoreMessages: false,
  lastSeq: 0,
  loadingEarlierMessages: false,
  streaming: false,
  streamingSessionId: null,
  sessionTokens: ZERO_USAGE,
  models: [],
  selectedModel: null,
  thinkingEffort: "low",
  budget: null,
  limits: null,
  error: null,
  initialized: false,
};

function webLastSessionKey(wsPath: string): string {
  return `lastSession:${wsPath}`;
}

function persistWebSession(wsPath: string | null | undefined, id: string | null): void {
  if (!IS_WEB || !wsPath) return;
  native.setUserPref(webLastSessionKey(wsPath), id ?? "", true);
}

function pickModel(models: ModelInfo[], id: string | null | undefined): ModelInfo | null {
  return (id ? models.find((m) => m.id === id) : undefined) ?? models[0] ?? null;
}

function resolveThinkingEffort(model: ModelInfo | null, preferred?: string | null): string {
  const efforts = model?.thinkingEfforts ?? [];
  if (preferred && efforts.includes(preferred)) return preferred;
  return efforts[0] ?? "low";
}

function guessMime(name: string): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
    json: "application/json",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return map[ext] ?? "application/octet-stream";
}

async function uploadAttachments(
  items: PlatformAttachmentInput[],
  target: OrchTarget,
): Promise<{ refs: BlobRef[]; views: AttachmentView[] }> {
  const refs: BlobRef[] = [];
  const views: AttachmentView[] = [];
  for (const item of items) {
    let bytes: Uint8Array;
    let mime: string;
    if (item.file) {
      bytes = new Uint8Array(await item.file.arrayBuffer());
      mime = item.file.type || guessMime(item.name);
    } else {
      const read = await native.readLocalFileBytes(item.path);
      bytes = read.bytes;
      mime = read.mimeType || guessMime(item.name);
    }
    const qs = new URLSearchParams({ name: item.name });
    const bodyCopy = new Uint8Array(bytes.byteLength);
    bodyCopy.set(bytes);
    const resp = await transportFetch(target, `/cloud/blobs?${qs.toString()}`, {
      method: "POST",
      headers: { "Content-Type": mime },
      body: bodyCopy.buffer,
    });
    if (!resp.ok) throw new Error(`Failed to upload ${item.name} (HTTP ${resp.status})`);
    const ref = (await resp.json()) as BlobRef;
    refs.push(ref);
    views.push({
      name: ref.name || item.name,
      path: item.file ? null : item.path,
      blobId: ref.blobId,
      mimeType: ref.mimeType,
      sizeBytes: ref.sizeBytes,
      width: ref.width ?? null,
      height: ref.height ?? null,
      lineRange: null,
      isImage: item.isImage,
    });
  }
  return { refs, views };
}

export const useChatStore = create(
  immer<ChatState & ChatActions>((set, get) => {
    const reducer = new SessionStreamReducer();
    let stopStream: (() => void) | null = null;
    let streamingTarget: OrchTarget | null = null;
    let sessionEpoch = 0;
    let initEpoch = 0;
    let isInitializing = false;
    let pendingDelta: Extract<SessionPatch, { type: "activeTextAppended" }> | null = null;
    let pendingSessionId: string | null = null;
    let rafId: number | null = null;

    const flushRafDelta = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!pendingDelta || !pendingSessionId) return;
      const patch = pendingDelta;
      const sid = pendingSessionId;
      pendingDelta = null;
      pendingSessionId = null;
      set((s) => applySessionPatch(s, sid, patch));
    };

    const dispatchPatch = (sid: string, patch: SessionPatch) => {
      if (patch.type === "fileInvalidated") {
        useArtifactsStore.getState().fileWritten(patch.path);
        return;
      }
      if (patch.type === "activeTextAppended") {
        if (
          pendingDelta &&
          pendingSessionId === sid &&
          pendingDelta.runId === patch.runId &&
          pendingDelta.itemId === patch.itemId &&
          pendingDelta.isReasoning === patch.isReasoning
        ) {
          pendingDelta.rev = patch.rev;
          pendingDelta.delta += patch.delta;
        } else {
          flushRafDelta();
          pendingDelta = { ...patch };
          pendingSessionId = sid;
        }
        if (rafId === null) {
          rafId = requestAnimationFrame(() => flushRafDelta());
        }
        return;
      }
      flushRafDelta();
      set((s) => applySessionPatch(s, sid, patch));
    };

    const closeActiveStream = () => {
      flushRafDelta();
      stopStream?.();
      stopStream = null;
    };

    const subscribeSession = (sid: string, target: OrchTarget, epoch: number): Promise<void> =>
      new Promise((resolve, reject) => {
        closeActiveStream();
        let settled = false;
        const finish = (err?: string) => {
          flushRafDelta();
          if (settled) return;
          settled = true;
          stopStream = null;
          if (err && err !== "cancelled") reject(new Error(err));
          else resolve();
        };

        const cancel = openSseStream({
          target,
          path: `/cloud/sessions/${encodeURIComponent(sid)}/stream?afterSeq=${reducer.lastSeq}`,
          streamKey: "session",
          afterSeq: reducer.lastSeq,
          onEvent: (_name, raw) => {
            if (epoch !== sessionEpoch) return;
            const ev = raw as SessionStreamEvent;
            const outcome = reducer.applyStreamEvent(ev);
            for (const patch of outcome.patches) {
              dispatchPatch(sid, patch);
            }
            if (ev.type === "done" && !ev.running) {
              cancel();
              finish();
            } else if (outcome.needsResync && reducer.lastSeq >= 0) {
              cancel();
              void subscribeSession(sid, target, epoch).then(resolve, reject);
            }
          },
          onError: (msg, fatal) => {
            if (epoch !== sessionEpoch) return;
            if (fatal) {
              cancel();
              finish(msg);
            }
          },
          onClose: () => finish(),
        });
        stopStream = cancel;
      });

    return {
      ...INITIAL_STATE,

      hydrateBootstrap: (boot) => {
        set((s) => {
          s.models = boot.models;
          s.limits = boot.limits;
          s.budget = boot.budget;
          const selectedModel = pickModel(boot.models, s.selectedModel?.id);
          s.selectedModel = selectedModel;
          s.thinkingEffort = resolveThinkingEffort(selectedModel, s.thinkingEffort);
        });
      },

      initialize: async () => {
        if (isInitializing || get().initialized) return;
        isInitializing = true;
        const epoch = initEpoch;
        try {
          const ws = useWorkspaceStore.getState();
          const wsPath = ws.activePath();
          const wsTarget = ws.activeTarget();
          const needBoot = get().models.length === 0 || get().limits === null;
          const emptyPage: SessionPageResponse = { items: [], nextCursor: null };
          const [sessionsRes, bootRes] = await Promise.all([
            wsPath
              ? apiFor(wsTarget)
                  .GET("/cloud/sessions", { params: { query: { workspace: wsPath, limit: SESSIONS_PAGE_SIZE } } })
                  .then((r) => r.data ?? emptyPage)
                  .catch(() => emptyPage)
              : Promise.resolve(emptyPage),
            needBoot
              ? cloudApi.GET("/bootstrap").then((r) => r.data ?? null).catch(() => null)
              : Promise.resolve(null),
          ]);
          const savedModel = native.getUserPref("selectedModel");
          const savedEffort = native.getUserPref("thinkingEffort");
          const savedSessionId = IS_WEB && wsPath ? native.getUserPref(webLastSessionKey(wsPath), true) : null;
          if (epoch !== initEpoch) return;
          set((s) => {
            const models = bootRes ? bootRes.models : s.models;
            const selectedModel = pickModel(models, savedModel ?? s.selectedModel?.id);
            s.sessions = sessionsRes.items;
            s.sessionsNextCursor = sessionsRes.nextCursor ?? null;
            s.models = models;
            if (bootRes) {
              s.limits = bootRes.limits;
              s.budget = bootRes.budget;
            }
            s.selectedModel = selectedModel;
            s.thinkingEffort = resolveThinkingEffort(selectedModel, savedEffort);
            s.initialized = true;
          });
          if (IS_WEB && savedSessionId && sessionsRes.items.some((sess) => sess.id === savedSessionId)) {
            void get().selectSession(savedSessionId);
          }
          if (!get().budget) void get().refreshBudget();
        } catch (e) {
          if (epoch === initEpoch) {
            set((s) => {
              s.initialized = false;
              s.error = errorMessage(e);
            });
          }
        } finally {
          if (epoch === initEpoch) isInitializing = false;
        }
      },

      reloadForWorkspace: async () => {
        sessionEpoch += 1;
        closeActiveStream();
        streamingTarget = null;
        reducer.reset();
        const ws = useWorkspaceStore.getState();
        const wsPath = ws.activePath();
        const wsTarget = ws.activeTarget();
        const freshId = newId();
        useArtifactsStore.getState().dropWorkspaceTabs();
        const emptyPage: SessionPageResponse = { items: [], nextCursor: null };
        const page = wsPath
          ? await apiFor(wsTarget)
              .GET("/cloud/sessions", { params: { query: { workspace: wsPath, limit: SESSIONS_PAGE_SIZE } } })
              .then((r) => r.data ?? emptyPage)
              .catch(() => emptyPage)
          : emptyPage;
        set((s) => {
          s.sessions = page.items;
          s.sessionsNextCursor = page.nextCursor ?? null;
          s.loadingMoreSessions = false;
          showSession(s, freshId, ZERO_USAGE);
          s.streaming = false;
          s.streamingSessionId = null;
        });
      },

      reset: () => {
        const running = get().streamingSessionId;
        if (running) {
          const cancelTarget = streamingTarget ?? useWorkspaceStore.getState().activeTarget();
          void apiFor(cancelTarget).POST("/cloud/sessions/{id}/cancel", { params: { path: { id: running } } }).catch(() => {});
        }
        sessionEpoch += 1;
        closeActiveStream();
        streamingTarget = null;
        reducer.reset();
        initEpoch += 1;
        isInitializing = false;
        set((s) => {
          Object.assign(s, INITIAL_STATE, { currentSessionId: newId() });
        });
      },

      newChat: () => {
        sessionEpoch += 1;
        closeActiveStream();
        streamingTarget = null;
        reducer.reset();
        const freshId = newId();
        persistWebSession(useWorkspaceStore.getState().activePath(), null);
        set((s) => {
          showSession(s, freshId, ZERO_USAGE);
          s.streaming = false;
          s.streamingSessionId = null;
        });
      },

      selectSession: async (id) => {
        if (get().currentSessionId === id) return;
        const myEpoch = ++sessionEpoch;
        closeActiveStream();
        streamingTarget = null;
        const ws = useWorkspaceStore.getState();
        const wsTarget = ws.activeTarget();
        persistWebSession(ws.activePath(), id);
        const target = get().sessions.find((s) => s.id === id);
        set((s) => {
          showSession(s, id, target ? usageFrom(target) : ZERO_USAGE);
          s.streaming = false;
          s.streamingSessionId = null;
        });
        try {
          const { data, error } = await apiFor(wsTarget).GET("/cloud/sessions/{id}/history", {
            params: { path: { id }, query: { limit: 50 } },
          });
          if (myEpoch !== sessionEpoch) return;
          if (error || !data) throw new Error(errorMessage(error ?? "Failed to load session history"));
          const patch = reducer.loadPage(id, data.records, data.hasMore, data.earliestSeq ?? null);
          dispatchPatch(id, patch);
          if (get().sessions.find((sess) => sess.id === id)?.running || Boolean(get().activeTurn)) {
            void get().followCloudSession(id);
          }
        } catch (e) {
          if (myEpoch === sessionEpoch) {
            set((s) => {
              if (s.currentSessionId === id) s.error = errorMessage(e);
            });
          }
        }
      },

      loadEarlierMessages: async () => {
        const state = get();
        if (!state.hasMoreMessages || state.loadingEarlierMessages || reducer.earliestSeq == null) return;
        const id = state.currentSessionId;
        const before = reducer.earliestSeq;
        const wsTarget = useWorkspaceStore.getState().activeTarget();
        set((s) => {
          s.loadingEarlierMessages = true;
        });
        try {
          const { data, error } = await apiFor(wsTarget).GET("/cloud/sessions/{id}/history", {
            params: { path: { id }, query: { limit: 50, before } },
          });
          if (error || !data) throw new Error(errorMessage(error ?? "Failed to load earlier history"));
          const patch = reducer.prependPage(data.records, data.hasMore, data.earliestSeq ?? null);
          set((s) => {
            if (s.currentSessionId !== id) return;
            s.loadingEarlierMessages = false;
            applySessionPatch(s, id, patch);
          });
        } catch (e) {
          set((s) => {
            if (s.currentSessionId === id) {
              s.loadingEarlierMessages = false;
              s.error = errorMessage(e);
            }
          });
        }
      },

      loadMoreSessions: async () => {
        const { sessionsNextCursor, loadingMoreSessions } = get();
        const ws = useWorkspaceStore.getState();
        const wsPath = ws.activePath();
        const wsTarget = ws.activeTarget();
        if (!wsPath || !sessionsNextCursor || loadingMoreSessions) return;
        set((s) => {
          s.loadingMoreSessions = true;
        });
        try {
          const { data } = await apiFor(wsTarget).GET("/cloud/sessions", {
            params: { query: { workspace: wsPath, limit: SESSIONS_PAGE_SIZE, cursor: sessionsNextCursor } },
          });
          if (!data || useWorkspaceStore.getState().activePath() !== wsPath) {
            set((s) => {
              s.loadingMoreSessions = false;
            });
            return;
          }
          set((s) => {
            const seen = new Set(s.sessions.map((item) => item.id));
            for (const item of data.items) {
              if (!seen.has(item.id)) s.sessions.push(item);
            }
            s.sessionsNextCursor = data.nextCursor ?? null;
            s.loadingMoreSessions = false;
          });
        } catch {
          set((s) => {
            s.loadingMoreSessions = false;
          });
        }
      },

      deleteSession: async (id) => {
        const wsTarget = useWorkspaceStore.getState().activeTarget();
        if (get().streaming && (get().streamingSessionId === id || get().currentSessionId === id)) {
          await apiFor(wsTarget).POST("/cloud/sessions/{id}/cancel", { params: { path: { id } } }).catch(() => {});
        }
        const { error } = await apiFor(wsTarget).DELETE("/cloud/sessions/{id}", { params: { path: { id } } });
        if (error) {
          set((s) => {
            s.error = errorMessage(error);
          });
          return;
        }
        if (get().currentSessionId === id) {
          sessionEpoch += 1;
          closeActiveStream();
          reducer.reset();
          persistWebSession(useWorkspaceStore.getState().activePath(), null);
        }
        set((s) => {
          s.sessions = s.sessions.filter((sess) => sess.id !== id);
          if (s.currentSessionId === id) {
            showSession(s, newId(), ZERO_USAGE);
            s.streaming = false;
            if (s.streamingSessionId === id) s.streamingSessionId = null;
          }
        });
      },

      send: async (prompt, attachments) => {
        const { streaming, currentSessionId, selectedModel } = get();
        const text = prompt.trim();
        if (streaming || (!text && attachments.length === 0)) return false;
        if (!selectedModel) {
          set((s) => {
            s.error = "Select a model before sending a message";
          });
          return false;
        }
        const sessionId = currentSessionId;
        const ws = useWorkspaceStore.getState();
        const workspace = ws.activePath();
        const wsTarget = ws.activeTarget();
        const idempotencyKey = newId();
        const myEpoch = ++sessionEpoch;
        closeActiveStream();
        streamingTarget = wsTarget;
        persistWebSession(workspace, sessionId);

        set((s) => {
          if (s.currentSessionId !== sessionId) return;
          s.error = null;
          s.streaming = true;
          s.streamingSessionId = sessionId;
        });

        try {
          const uploaded = attachments.length > 0 ? await uploadAttachments(attachments, wsTarget) : { refs: [], views: [] };
          for (const patch of reducer.beginOptimisticTurn(idempotencyKey, text, uploaded.views)) {
            dispatchPatch(sessionId, patch);
          }

          const { data, error, response } = await apiFor(wsTarget).POST("/cloud/sessions/{id}/turns", {
            params: { path: { id: sessionId } },
            headers: { "Idempotency-Key": idempotencyKey },
            body: {
              prompt: text,
              model: selectedModel.id,
              workspace,
              attachments: uploaded.refs,
              thinkingEffort: get().thinkingEffort,
              platform: IS_WEB ? "web" : "desktop",
            },
          });

          if (!response.ok || error || !data) {
            for (const patch of reducer.abortOptimisticTurn()) {
              dispatchPatch(sessionId, patch);
            }
            throw new Error(errorMessage(error ?? `Turn request failed (HTTP ${response.status})`));
          }

          await subscribeSession(sessionId, wsTarget, myEpoch);
          void get().refreshBudget();
          void queryClient.invalidateQueries({ queryKey: ["get", "/cloud/sessions"] });
          return true;
        } catch (e) {
          const message = errorMessage(e);
          set((s) => {
            if (s.currentSessionId === sessionId && message !== "cancelled") s.error = message;
          });
          return false;
        } finally {
          if (get().streamingSessionId === sessionId) streamingTarget = null;
          set((s) => {
            if (s.streamingSessionId === sessionId) s.streamingSessionId = null;
            if (s.currentSessionId === sessionId) {
              s.streaming = false;
              if (s.activeTurn) s.activeTurn.message.streaming = false;
            }
          });
        }
      },

      followCloudSession: async (id) => {
        if (get().streaming || get().currentSessionId !== id) return;
        const myEpoch = ++sessionEpoch;
        const wsTarget = useWorkspaceStore.getState().activeTarget();
        streamingTarget = wsTarget;
        set((s) => {
          if (s.currentSessionId !== id) return;
          s.error = null;
          s.streaming = true;
          s.streamingSessionId = id;
        });
        try {
          await subscribeSession(id, wsTarget, myEpoch);
          void get().refreshBudget();
        } catch (e) {
          const message = errorMessage(e);
          set((s) => {
            if (s.currentSessionId === id && message !== "cancelled") s.error = message;
          });
        } finally {
          if (get().streamingSessionId === id) streamingTarget = null;
          set((s) => {
            if (s.streamingSessionId === id) s.streamingSessionId = null;
            if (s.currentSessionId === id) {
              s.streaming = false;
              if (s.activeTurn) s.activeTurn.message.streaming = false;
            }
          });
        }
      },

      handleCloudEvent: (event) => {
        const activePath = useWorkspaceStore.getState().activePath();
        if (activePath !== event.workspace) return;
        if (event.type === "sessionDeleted") {
          if (get().currentSessionId === event.sessionId) {
            sessionEpoch += 1;
            closeActiveStream();
            reducer.reset();
          }
          set((s) => {
            s.sessions = s.sessions.filter((sess) => sess.id !== event.sessionId);
            if (s.currentSessionId === event.sessionId) {
              showSession(s, newId(), ZERO_USAGE);
              s.streaming = false;
              if (s.streamingSessionId === event.sessionId) s.streamingSessionId = null;
            }
          });
          return;
        }
        void get().refreshSessions();
        const state = get();
        if (event.sessionId !== state.currentSessionId || state.streaming) return;
        if (event.running || event.lastSeq > state.lastSeq) {
          void state.followCloudSession(event.sessionId);
        }
      },

      handleResyncRequired: async () => {
        await Promise.allSettled([get().refreshSessions(), get().refreshBudget()]);
        const state = get();
        if (state.streaming) return;
        const existing = state.sessions.find((s) => s.id === state.currentSessionId);
        if (!existing) return;
        try {
          const wsTarget = useWorkspaceStore.getState().activeTarget();
          const { data } = await apiFor(wsTarget).GET("/cloud/sessions/{id}/history", {
            params: { path: { id: existing.id }, query: { limit: 50 } },
          });
          if (!data) return;
          dispatchPatch(existing.id, reducer.loadPage(existing.id, data.records, data.hasMore, data.earliestSeq ?? null));
          if (existing.running || Boolean(get().activeTurn)) {
            void get().followCloudSession(existing.id);
          }
        } catch {
        }
      },

      cancel: () => {
        const targetSessionId = get().streamingSessionId ?? get().currentSessionId;
        const cancelTarget = streamingTarget ?? useWorkspaceStore.getState().activeTarget();
        void apiFor(cancelTarget).POST("/cloud/sessions/{id}/cancel", { params: { path: { id: targetSessionId } } }).catch(() => {});
      },

      setSelectedModel: (id) => {
        const model = get().models.find((m) => m.id === id);
        if (!model) return;
        const nextEffort = resolveThinkingEffort(model, get().thinkingEffort);
        set((s) => {
          s.selectedModel = model;
          s.thinkingEffort = nextEffort;
        });
        native.setUserPref("selectedModel", id);
      },

      setThinkingEffort: (effort) => {
        const allowed = get().selectedModel?.thinkingEfforts ?? [];
        if (!allowed.includes(effort)) return;
        set((s) => {
          s.thinkingEffort = effort;
        });
        native.setUserPref("thinkingEffort", effort);
      },

      refreshSessions: async () => {
        try {
          const ws = useWorkspaceStore.getState();
          const wsPath = ws.activePath();
          const wsTarget = ws.activeTarget();
          if (!wsPath) return;
          const { data } = await apiFor(wsTarget).GET("/cloud/sessions", {
            params: { query: { workspace: wsPath, limit: SESSIONS_PAGE_SIZE } },
          });
          if (!data || useWorkspaceStore.getState().activePath() !== wsPath) return;
          set((s) => {
            s.sessions = data.items;
            s.sessionsNextCursor = data.nextCursor ?? null;
            if (!s.streaming) {
              const current = data.items.find((sess) => sess.id === s.currentSessionId);
              if (current) s.sessionTokens = usageFrom(current);
            }
          });
        } catch {
        }
      },

      refreshBudget: async () => {
        try {
          const { data } = await cloudApi.GET("/budget");
          if (data) set((s) => { s.budget = data; });
        } catch {
        }
      },

      dismissError: () =>
        set((s) => {
          s.error = null;
        }),
    };
  }),
);

useWorkspaceStore.subscribe((state, prev) => {
  if (state.current?.id !== prev.current?.id && useChatStore.getState().initialized) {
    void useChatStore.getState().reloadForWorkspace();
  }
});
