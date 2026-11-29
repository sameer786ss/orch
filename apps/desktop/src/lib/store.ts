import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { listen } from "@tauri-apps/api/event";
import * as api from "./api";
import { newId } from "./api";
import { useWorkspaceStore } from "./workspace";
import { useArtifactsStore } from "./artifacts";
import { useConnectorsStore } from "./connectors";
import { useGithubStore } from "./github";
import type {
  AttachmentRef,
  AttachmentView,
  BootstrapResponse,
  Budget,
  ChatMessage,
  ClientLimits,
  MessageItem,
  ModelInfo,
  SessionStateView,
  SessionSummary,
  UserEvent,
} from "./api";

export type MessageAttachment = AttachmentView;
export type ReasoningItem = Extract<MessageItem, { type: "reasoning" }>;
export type ToolCallItem = Extract<MessageItem, { type: "toolCall" }>;
export type WorkRunItem = Extract<MessageItem, { type: "work" }>;
export type TextItem = Extract<MessageItem, { type: "text" }>;
export type CompactedItem = Extract<MessageItem, { type: "compacted" }>;
export type { MessageItem, ChatMessage };

interface TokenUsage {
  contextTokens: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  reasoningTokens?: number;
}

const ZERO_USAGE: TokenUsage = { contextTokens: 0 };

function usageFrom(session: SessionSummary): TokenUsage {
  return {
    contextTokens: session.contextTokens,
    inputTokens: session.inputTokens,
    outputTokens: session.outputTokens,
    cachedTokens: session.cachedTokens,
    reasoningTokens: session.reasoningTokens,
  };
}

function showSession(s: ChatState, id: string, tokens: TokenUsage) {
  s.currentSessionId = id;
  s.messages = [];
  s.hasMoreMessages = false;
  s.lastSeq = 0;
  s.loadingEarlierMessages = false;
  s.sessionTokens = tokens;
  s.error = null;
}

function applySessionView(s: ChatState, sessionId: string, snap: SessionStateView) {
  if (s.currentSessionId !== sessionId) return;
  s.messages = snap.messages;
  s.hasMoreMessages = snap.hasMore;
  s.lastSeq = snap.lastSeq;
  s.streaming = snap.streaming;
  if (snap.usage) s.sessionTokens = snap.usage;
}

interface ChatState {
  connectorSelections: Record<string, string[]>;
  sessions: SessionSummary[];
  currentSessionId: string;
  messages: ChatMessage[];
  hasMoreMessages: boolean;
  lastSeq: number;
  loadingEarlierMessages: boolean;
  streaming: boolean;
  streamingSessionId: string | null;
  sessionTokens: TokenUsage;
  models: ModelInfo[];
  selectedModel: ModelInfo | null;
  thinkingEffort: string;
  budget: Budget | null;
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
  deleteSession: (id: string) => Promise<void>;
  send: (prompt: string, attachments: AttachmentRef[]) => Promise<boolean>;
  followCloudSession: (id: string) => Promise<void>;
  handleCloudEvent: (event: Extract<UserEvent, { type: "sessionChanged" | "sessionDeleted" }>) => void;
  cancel: () => void;
  toggleConnector: (id: string) => void;
  pruneConnectors: (connectedIds: string[]) => void;
  setSelectedModel: (id: string) => void;
  setThinkingEffort: (effort: string) => void;
  refreshSessions: () => Promise<void>;
  refreshBudget: () => Promise<void>;
  dismissError: () => void;
}

type ChatStore = ChatState & ChatActions;

const NO_CONNECTORS: string[] = [];

export function selectActiveConnectors(state: ChatState): string[] {
  return state.connectorSelections[state.currentSessionId] ?? NO_CONNECTORS;
}

const INITIAL_STATE: ChatState = {
  connectorSelections: {},
  sessions: [],
  currentSessionId: newId(),
  messages: [],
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

type UnlistenFn = () => void;
let boundUnlisteners: UnlistenFn[] = [];
let listenerEpoch = 0;
let initEpoch = 0;
let isInitializing = false;

function unbindListeners() {
  listenerEpoch += 1;
  for (const fn of boundUnlisteners) fn();
  boundUnlisteners = [];
}

async function bindListeners() {
  unbindListeners();
  const epoch = listenerEpoch;
  const results = await Promise.allSettled([
    listen("sessions-updated", () => {
      void useChatStore.getState().refreshSessions();
    }),
    listen<{ error?: string | null }>("connector-changed", (event) => {
      if (event.payload?.error) useConnectorsStore.getState().setError(event.payload.error);
      void useConnectorsStore.getState().refresh();
    }),
    listen<{ error?: string | null }>("github-changed", (event) => {
      void useGithubStore.getState().finishConnect(event.payload?.error);
    }),
  ]);
  const fns = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failure) {
    for (const fn of fns) fn();
    throw failure.reason;
  }
  if (epoch !== listenerEpoch) {
    for (const fn of fns) fn();
    return;
  }
  boundUnlisteners = fns;
}

function pickModel(models: ModelInfo[], id: string | null | undefined): ModelInfo | null {
  return (id ? models.find((m) => m.id === id) : undefined) ?? models[0] ?? null;
}

function resolveThinkingEffort(model: ModelInfo | null, preferred?: string | null): string {
  const efforts = model?.thinkingEfforts ?? [];
  if (preferred && efforts.includes(preferred)) return preferred;
  return efforts[0] ?? "low";
}

export const useChatStore = create(
  immer<ChatStore>((set, get) => ({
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
        const wsPath = useWorkspaceStore.getState().current?.path ?? null;
        const needBoot = get().models.length === 0 || get().limits === null;
        const [sessions, boot, savedModel, savedEffort] = await Promise.all([
          wsPath ? api.listSessionsForWorkspace(wsPath).catch(() => [] as SessionSummary[]) : Promise.resolve([] as SessionSummary[]),
          needBoot ? api.getBootstrap() : Promise.resolve(null),
          api.getUserPref("selectedModel").catch(() => null),
          api.getUserPref("thinkingEffort").catch(() => null),
        ]);
        if (epoch !== initEpoch) return;
        set((s) => {
          const models = boot ? boot.models : s.models;
          const selectedModel = pickModel(models, savedModel ?? s.selectedModel?.id);
          s.sessions = sessions;
          s.models = models;
          if (boot) {
            s.limits = boot.limits;
            s.budget = boot.budget;
          }
          s.selectedModel = selectedModel;
          s.thinkingEffort = resolveThinkingEffort(selectedModel, savedEffort);
        });
        await bindListeners();
        if (epoch !== initEpoch) return;
        set((s) => { s.initialized = true; });
        if (!get().budget) void get().refreshBudget();
      } catch (e) {
        if (epoch === initEpoch) {
          set((s) => {
            s.initialized = false;
            s.error = api.errorMessage(e);
          });
        }
      } finally {
        if (epoch === initEpoch) isInitializing = false;
      }
    },

    reloadForWorkspace: async () => {
      const running = get().streamingSessionId;
      if (running) await api.cancelChat(running).catch(() => undefined);
      await api.resetSession().catch(() => undefined);
      const wsPath = useWorkspaceStore.getState().current?.path ?? null;
      const freshId = newId();
      useArtifactsStore.getState().dropWorkspaceTabs();
      const sessions = wsPath ? await api.listSessionsForWorkspace(wsPath).catch(() => [] as SessionSummary[]) : [];
      set((s) => {
        s.sessions = sessions;
        showSession(s, freshId, ZERO_USAGE);
        s.streaming = false;
        s.streamingSessionId = null;
      });
    },

    reset: () => {
      const running = get().streamingSessionId;
      if (running) void api.cancelChat(running).catch(() => undefined);
      void api.resetSession().catch(() => undefined);
      initEpoch += 1;
      isInitializing = false;
      unbindListeners();
      set((s) => { Object.assign(s, INITIAL_STATE, { currentSessionId: newId() }); });
    },

    newChat: () => {
      if (get().streaming) return;
      const freshId = newId();
      void api.resetSession().catch(() => undefined);
      set((s) => { showSession(s, freshId, ZERO_USAGE); });
    },

    selectSession: async (id) => {
      if (get().streaming || get().currentSessionId === id) return;
      const target = get().sessions.find((s) => s.id === id);
      set((s) => { showSession(s, id, target ? usageFrom(target) : ZERO_USAGE); });
      try {
        const snap = await api.loadSession(id, 50);
        set((s) => { applySessionView(s, id, snap); });
        if (get().sessions.find((sess) => sess.id === id)?.running) {
          void get().followCloudSession(id);
        }
      } catch (e) {
        set((s) => { if (s.currentSessionId === id) s.error = api.errorMessage(e); });
      }
    },

    loadEarlierMessages: async () => {
      const state = get();
      if (!state.hasMoreMessages || state.loadingEarlierMessages) return;
      const id = state.currentSessionId;
      set((s) => { s.loadingEarlierMessages = true; });
      try {
        const snap = await api.loadEarlierSession(id, 50);
        set((s) => {
          if (s.currentSessionId !== id) return;
          s.loadingEarlierMessages = false;
          applySessionView(s, id, snap);
        });
      } catch (e) {
        set((s) => {
          if (s.currentSessionId === id) {
            s.loadingEarlierMessages = false;
            s.error = api.errorMessage(e);
          }
        });
      }
    },

    deleteSession: async (id) => {
      if (get().streaming && (get().streamingSessionId === id || get().currentSessionId === id)) {
        try { await api.cancelChat(id); } catch {}
      }
      try {
        await api.clearSession(id);
      } catch (e) {
        set((s) => { s.error = api.errorMessage(e); });
        return;
      }
      const isCurrent = get().currentSessionId === id;
      if (isCurrent) void api.resetSession().catch(() => undefined);
      set((s) => {
        s.sessions = s.sessions.filter((sess) => sess.id !== id);
        delete s.connectorSelections[id];
        if (s.currentSessionId === id) {
          showSession(s, newId(), ZERO_USAGE);
          s.streaming = false;
          if (s.streamingSessionId === id) s.streamingSessionId = null;
        }
      });
    },

    send: async (prompt, attachments) => {
      const { streaming, currentSessionId, selectedModel, connectorSelections } = get();
      const text = prompt.trim();
      if (streaming) return false;
      if (!text && attachments.length === 0) return false;
      if (!selectedModel) {
        set((s) => { s.error = "Select a model before sending a message"; });
        return false;
      }
      const sessionId = currentSessionId;
      set((s) => {
        if (s.currentSessionId !== sessionId) return;
        s.error = null;
        s.streaming = true;
        s.streamingSessionId = sessionId;
      });
      let received = false;
      try {
        await api.startChat(
          sessionId,
          selectedModel.id,
          text,
          attachments,
          connectorSelections[sessionId] ?? [],
          get().thinkingEffort,
          (snap) => {
            received = true;
            set((s) => { applySessionView(s, sessionId, snap); });
          }
        );
        void get().refreshBudget();
        return true;
      } catch (e) {
        const message = api.errorMessage(e);
        set((s) => {
          if (s.currentSessionId === sessionId && message !== "cancelled") s.error = message;
        });
        return received;
      } finally {
        set((s) => {
          if (s.streamingSessionId === sessionId) s.streamingSessionId = null;
          if (s.currentSessionId === sessionId) s.streaming = false;
        });
      }
    },

    followCloudSession: async (id) => {
      if (get().streaming || get().currentSessionId !== id) return;
      set((s) => {
        if (s.currentSessionId !== id) return;
        s.error = null;
        s.streaming = true;
        s.streamingSessionId = id;
      });
      try {
        await api.streamCloudSession(id, (snap) => {
          set((s) => { applySessionView(s, id, snap); });
        });
        void get().refreshBudget();
      } catch (e) {
        const message = api.errorMessage(e);
        set((s) => {
          if (s.currentSessionId === id && message !== "cancelled") s.error = message;
        });
      } finally {
        set((s) => {
          if (s.streamingSessionId === id) s.streamingSessionId = null;
          if (s.currentSessionId === id) s.streaming = false;
        });
      }
    },

    handleCloudEvent: (event) => {
      const ws = useWorkspaceStore.getState().current;
      if (!ws || ws.kind !== "cloud" || ws.path !== event.workspace) return;
      if (event.type === "sessionDeleted") {
        if (get().currentSessionId === event.sessionId) void api.resetSession().catch(() => undefined);
        set((s) => {
          s.sessions = s.sessions.filter((sess) => sess.id !== event.sessionId);
          delete s.connectorSelections[event.sessionId];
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

    toggleConnector: (id) => {
      set((s) => {
        const current = s.connectorSelections[s.currentSessionId] ?? [];
        const next = current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id];
        if (next.length === 0) delete s.connectorSelections[s.currentSessionId];
        else s.connectorSelections[s.currentSessionId] = next;
      });
    },

    pruneConnectors: (connectedIds) => {
      set((s) => {
        for (const [sessionId, selected] of Object.entries(s.connectorSelections)) {
          const kept = selected.filter((id) => connectedIds.includes(id));
          if (kept.length === 0) delete s.connectorSelections[sessionId];
          else if (kept.length !== selected.length) s.connectorSelections[sessionId] = kept;
        }
      });
    },

    cancel: () => {
      const target = get().streamingSessionId ?? get().currentSessionId;
      void api.cancelChat(target).catch(() => undefined);
    },

    setSelectedModel: (id) => {
      const model = get().models.find((m) => m.id === id);
      if (!model) return;
      const nextEffort = resolveThinkingEffort(model, get().thinkingEffort);
      set((s) => {
        s.selectedModel = model;
        s.thinkingEffort = nextEffort;
      });
      void api.setUserPref("selectedModel", id).catch(() => undefined);
    },

    setThinkingEffort: (effort) => {
      const allowed = get().selectedModel?.thinkingEfforts ?? [];
      if (!allowed.includes(effort)) return;
      set((s) => { s.thinkingEffort = effort; });
      void api.setUserPref("thinkingEffort", effort).catch(() => undefined);
    },

    refreshSessions: async () => {
      try {
        const wsPath = useWorkspaceStore.getState().current?.path ?? null;
        if (!wsPath) return;
        const sessions = await api.listSessionsForWorkspace(wsPath);
        if (useWorkspaceStore.getState().current?.path !== wsPath) return;
        set((s) => {
          s.sessions = sessions;
          if (!s.streaming) {
            const current = sessions.find((sess) => sess.id === s.currentSessionId);
            if (current) s.sessionTokens = usageFrom(current);
          }
        });
      } catch {
        return;
      }
    },

    refreshBudget: async () => {
      try {
        const budget = await api.getBudget();
        set((s) => { s.budget = budget; });
      } catch {
        return;
      }
    },

    dismissError: () => {
      set((s) => { s.error = null; });
    },
  }))
);

useWorkspaceStore.subscribe((state, prev) => {
  if (state.current?.id !== prev.current?.id && useChatStore.getState().initialized) {
    void useChatStore.getState().reloadForWorkspace();
  }
});
