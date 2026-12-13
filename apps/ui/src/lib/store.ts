import {
  uploadBinaryFile,
  type AttachmentRefDto,
  type BudgetStatusDto,
  type ClientLimitsDto,
  type ModelOptionDto,
  type SessionSummaryDto,
  type ThinkingLevel,
  type UiStreamEventDto,
} from "@orch/api-client";
import {
  DEFAULT_MODEL_ID,
  DEFAULT_THINKING_LEVEL,
  THINKING_LEVELS,
  applyUiStreamEvent,
  toModelOptionDtos,
} from "@orch/protocol";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useArtifactsStore } from "./artifacts";
import { registerAuthResetHandler, useAuthStore } from "./auth";
import { registerDiffFetcher, seedDiffCache, type FileDiffDocument } from "./diffs";
import type { PlatformAttachmentInput } from "./native";
import {
  addSentryBreadcrumb,
  captureSentryError,
  captureSentryMessage,
  syncSentryScopeContext,
} from "./sentry";
import {
  attachSessionStream,
  errorMessage,
  getTargetClient,
  newId,
  streamChat,
} from "./transport";
import type { AttachmentView, ChatMessageView } from "./viewTypes";
import { useWorkspaceStore } from "./workspaces";

const MODEL_PREF_KEY = "orch.chat.model";
const THINKING_PREF_KEY = "orch.chat.thinking";

function parseThinkingLevel(raw: string | null | undefined): ThinkingLevel {
  return raw && (THINKING_LEVELS as readonly string[]).includes(raw)
    ? (raw as ThinkingLevel)
    : DEFAULT_THINKING_LEVEL;
}

interface ActiveTurnState {
  message: ChatMessageView;
  rev: number;
}

interface ChatState {
  sessions: SessionSummaryDto[];
  sessionsNextCursor: string | null;
  loadingMoreSessions: boolean;
  currentSessionId: string;
  messages: ChatMessageView[];
  optimisticUser: ChatMessageView | null;
  activeTurn: ActiveTurnState | null;
  queuedSteers: string[];
  renderKeys: Record<string, string>;
  hasMoreMessages: boolean;
  nextBeforeSeq: number | null;
  loadingEarlierMessages: boolean;
  streaming: boolean;
  models: ModelOptionDto[];
  selectedModel: ModelOptionDto | null;
  thinkingEffort: ThinkingLevel;
  limits: ClientLimitsDto | null;
  budget: BudgetStatusDto | null;
  sessionTokens: { contextTokens: number; cachedTokens?: number; inputTokens?: number };
  error: string | null;
}

interface ChatActions {
  initialize: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  loadMoreSessions: () => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<void>;
  loadEarlierMessages: () => Promise<void>;
  newChat: () => void;
  setSelectedModel: (modelId: string) => void;
  setThinkingEffort: (effort: ThinkingLevel) => void;
  send: (text: string, attachments: PlatformAttachmentInput[]) => Promise<boolean>;
  cancel: () => Promise<void>;
  applySessionSummary: (summary: SessionSummaryDto) => void;
  removeSessionFromList: (sessionId: string) => void;
  applyBudgetDto: (budget: BudgetStatusDto) => void;
  dismissError: () => void;
  reset: () => void;
}

let activeStreamAbort: AbortController | null = null;

function defaultModels(): ModelOptionDto[] {
  return toModelOptionDtos();
}

function readSavedPref(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function hasTurnContent(msg: ChatMessageView): boolean {
  if (msg.notice || msg.error) return true;
  return msg.items.some((item) => item.type !== "work");
}

function commitActiveTurnToMessages(
  draft: {
    messages: ChatMessageView[];
    renderKeys: Record<string, string>;
    activeTurn: ActiveTurnState | null;
  },
  aborted: boolean,
): void {
  if (!draft.activeTurn) return;
  const msg = draft.activeTurn.message;
  applyUiStreamEvent(msg, { type: "turn_done", aborted });
  draft.messages.push(msg);
  draft.renderKeys[msg.id] = msg.id;
  draft.activeTurn = null;
}

function beginOptimisticTurn(
  draft: {
    messages: ChatMessageView[];
    renderKeys: Record<string, string>;
    optimisticUser: ChatMessageView | null;
    activeTurn: ActiveTurnState | null;
    queuedSteers: string[];
    streaming: boolean;
  },
  optimisticId: string,
  text: string,
  attachments: AttachmentView[],
  flushExisting: boolean,
): void {
  if (flushExisting) {
    draft.queuedSteers = [];
    if (draft.optimisticUser) {
      draft.messages.push(draft.optimisticUser);
      draft.optimisticUser = null;
    }
    commitActiveTurnToMessages(draft, false);
  }
  draft.streaming = true;
  draft.optimisticUser = {
    id: optimisticId,
    role: "user",
    ts: Date.now(),
    text,
    attachments,
    items: [],
  };
  draft.activeTurn = {
    rev: 1,
    message: {
      id: `bot-${newId()}`,
      role: "assistant",
      ts: Date.now(),
      attachments: [],
      items: [
        {
          type: "work",
          id: `work-${newId()}`,
          active: true,
          stopped: false,
        },
      ],
      streaming: true,
    },
  };
}

async function persistSessionModelUpdate(
  sessionId: string,
  sessions: SessionSummaryDto[],
  model?: string,
  thinkingLevel?: ThinkingLevel,
): Promise<void> {
  if (!sessions.some((s) => s.id === sessionId)) return;
  const target = useWorkspaceStore.getState().activeTarget();
  const api = await getTargetClient(target);
  const { error, response } = await api.PATCH("/v1/sessions/{id}/model", {
    params: { path: { id: sessionId } },
    body: { model, thinkingLevel },
  });
  if (error) {
    captureSentryError(error, {
      area: "chat",
      action: "update_session_model",
      status: response.status,
      extra: { sessionId, model, thinkingLevel },
    });
    useChatStore.setState((s) => {
      s.error = errorMessage(error);
    });
  }
}

export const useChatStore = create(
  immer<ChatState & ChatActions>((set, get) => ({
    sessions: [],
    sessionsNextCursor: null,
    loadingMoreSessions: false,
    currentSessionId: newId(),
    messages: [],
    optimisticUser: null,
    activeTurn: null,
    queuedSteers: [],
    renderKeys: {},
    hasMoreMessages: false,
    nextBeforeSeq: null,
    loadingEarlierMessages: false,
    streaming: false,
    models: defaultModels(),
    selectedModel: defaultModels()[0] ?? null,
    thinkingEffort: parseThinkingLevel(readSavedPref(THINKING_PREF_KEY, DEFAULT_THINKING_LEVEL)),
    limits: null,
    budget: null,
    sessionTokens: { contextTokens: 0, cachedTokens: 0, inputTokens: 0 },
    error: null,

    initialize: async () => {
      const target = useWorkspaceStore.getState().activeTarget();
      try {
        const cachedBoot =
          target === "cloud" ? useAuthStore.getState().consumeInitialBootstrap() : null;
        const boot =
          cachedBoot ??
          (await (async () => {
            const api = await getTargetClient(target);
            const { data, error } = await api.GET("/v1/bootstrap");
            if (error || !data) {
              throw new Error(errorMessage(error ?? "Failed to bootstrap"));
            }
            return data;
          })());

        const savedModelId = readSavedPref(MODEL_PREF_KEY, DEFAULT_MODEL_ID);
        const selected =
          boot.models.find((m) => m.id === savedModelId) ?? boot.models[0] ?? null;

        set((s) => {
          s.models = boot.models;
          s.selectedModel = selected;
          s.limits = boot.limits;
          s.budget = boot.budget;
        });
        syncSentryScopeContext({
          model: selected?.id ?? null,
          thinkingEffort: get().thinkingEffort,
        });
      } catch (e) {
        captureSentryError(e, { area: "chat", action: "bootstrap", extra: { target } });
        set((s) => {
          s.error = errorMessage(e);
        });
      }

      activeStreamAbort?.abort();
      activeStreamAbort = null;
      const nextSessionId = newId();
      set((s) => {
        s.currentSessionId = nextSessionId;
        s.messages = [];
        s.optimisticUser = null;
        s.activeTurn = null;
        s.queuedSteers = [];
        s.hasMoreMessages = false;
        s.nextBeforeSeq = null;
        s.streaming = false;
        s.sessionTokens = { contextTokens: 0, cachedTokens: 0, inputTokens: 0 };
      });
      syncSentryScopeContext({ sessionId: nextSessionId, contextTokens: 0 });
      await get().refreshSessions();
    },

    refreshSessions: async () => {
      const target = useWorkspaceStore.getState().activeTarget();
      const workspaceUri = useWorkspaceStore.getState().activePath();
      try {
        const api = await getTargetClient(target);
        const { data: page, error } = await api.GET("/v1/sessions", {
          params: { query: { workspaceUri, limit: 40 } },
        });
        if (error || !page) {
          throw new Error(errorMessage(error ?? "Failed to load sessions"));
        }

        set((s) => {
          s.sessions = page.sessions;
          s.sessionsNextCursor = page.nextCursor ?? null;
        });
      } catch (err) {
        captureSentryError(err, {
          area: "chat",
          action: "refresh_sessions",
          level: "warning",
          extra: { target },
        });
      }
    },

    loadMoreSessions: async () => {
      const { sessionsNextCursor, loadingMoreSessions } = get();
      if (!sessionsNextCursor || loadingMoreSessions) return;
      const target = useWorkspaceStore.getState().activeTarget();
      const workspaceUri = useWorkspaceStore.getState().activePath();

      set((s) => {
        s.loadingMoreSessions = true;
      });
      try {
        const api = await getTargetClient(target);
        const { data: page, error, response } = await api.GET("/v1/sessions", {
          params: {
            query: { workspaceUri, limit: 40, cursor: sessionsNextCursor },
          },
        });
        if (error || !page) {
          throw Object.assign(new Error(errorMessage(error ?? "Failed to load more sessions")), {
            status: response.status,
          });
        }

        set((s) => {
          s.sessions = [...s.sessions, ...page.sessions];
          s.sessionsNextCursor = page.nextCursor ?? null;
          s.loadingMoreSessions = false;
        });
      } catch (err) {
        captureSentryError(err, {
          area: "chat",
          action: "load_more_sessions",
          extra: { target },
        });
        set((s) => {
          s.loadingMoreSessions = false;
        });
      }
    },

    selectSession: async (sessionId: string) => {
      activeStreamAbort?.abort();
      activeStreamAbort = null;
      const target = useWorkspaceStore.getState().activeTarget();
      useArtifactsStore.getState().dropWorkspaceTabs();

      set((s) => {
        s.currentSessionId = sessionId;
        s.messages = [];
        s.optimisticUser = null;
        s.activeTurn = null;
        s.queuedSteers = [];
        s.streaming = false;
        s.error = null;
      });

      syncSentryScopeContext({ sessionId, target });
      addSentryBreadcrumb("chat", `select session ${sessionId}`, { target });

      try {
        const api = await getTargetClient(target);
        const { data: hist, error, response } = await api.GET("/v1/sessions/{id}/history", {
          params: { path: { id: sessionId }, query: { limit: 200 } },
        });
        if (error || !hist) {
          throw Object.assign(new Error(errorMessage(error ?? "Failed to load conversation")), {
            status: response.status,
          });
        }

        const latestUsage = hist.latestUsage ?? {
          contextTokens: 0,
          cachedTokens: 0,
          inputTokens: 0,
        };
        seedDiffCache(hist.diffs ?? {});
        set((s) => {
          s.messages = hist.messages ?? [];
          s.hasMoreMessages = hist.hasMore;
          s.nextBeforeSeq = hist.nextBefore ?? null;
          s.sessionTokens = {
            contextTokens: latestUsage.contextTokens,
            cachedTokens: latestUsage.cachedTokens,
            inputTokens: latestUsage.inputTokens,
          };
          s.streaming = hist.isRunning;
        });
        syncSentryScopeContext({ contextTokens: latestUsage.contextTokens });

        if (hist.isRunning) {
          const ac = new AbortController();
          activeStreamAbort = ac;
          let sawTurnDone = false;
          void attachSessionStream(
            target,
            sessionId,
            (ev) => {
              if (ev.type === "turn_done") sawTurnDone = true;
              applyUiEvent(sessionId, ev);
            },
            ac.signal,
            false,
          )
            .then(async () => {
              if (ac.signal.aborted || sawTurnDone || get().currentSessionId !== sessionId) return;
              const { data: latest } = await api.GET("/v1/sessions/{id}/history", {
                params: { path: { id: sessionId }, query: { limit: 200 } },
              });
              if (!latest || ac.signal.aborted || get().currentSessionId !== sessionId) return;
              seedDiffCache(latest.diffs ?? {});
              set((s) => {
                s.messages = latest.messages ?? [];
                s.hasMoreMessages = latest.hasMore;
                s.nextBeforeSeq = latest.nextBefore ?? null;
                if (latest.latestUsage) {
                  s.sessionTokens = {
                    contextTokens: latest.latestUsage.contextTokens,
                    cachedTokens: latest.latestUsage.cachedTokens,
                    inputTokens: latest.latestUsage.inputTokens,
                  };
                }
                s.optimisticUser = null;
                s.activeTurn = null;
                s.queuedSteers = [];
                s.streaming = latest.isRunning;
              });
            })
            .catch((err) => {
              if (!ac.signal.aborted) {
                captureSentryError(err, {
                  area: "chat",
                  action: "attach_session_stream",
                  extra: { target, sessionId },
                });
              }
            });
        }
      } catch (e) {
        captureSentryError(e, {
          area: "chat",
          action: "select_session",
          extra: { target, sessionId },
        });
        set((s) => {
          s.error = errorMessage(e);
        });
      }
    },

    loadEarlierMessages: async () => {
      const { currentSessionId, nextBeforeSeq, loadingEarlierMessages } = get();
      if (loadingEarlierMessages || nextBeforeSeq === null) return;
      const target = useWorkspaceStore.getState().activeTarget();
      set((s) => {
        s.loadingEarlierMessages = true;
      });
      try {
        const api = await getTargetClient(target);
        const { data: hist, error, response } = await api.GET("/v1/sessions/{id}/history", {
          params: {
            path: { id: currentSessionId },
            query: { limit: 200, before: nextBeforeSeq },
          },
        });
        if (error || !hist) {
          throw Object.assign(new Error(errorMessage(error ?? "Failed to load earlier messages")), {
            status: response.status,
          });
        }

        seedDiffCache(hist.diffs ?? {});
        set((s) => {
          s.messages = [...(hist.messages ?? []), ...s.messages];
          s.hasMoreMessages = hist.hasMore;
          s.nextBeforeSeq = hist.nextBefore ?? null;
          s.loadingEarlierMessages = false;
        });
      } catch (err) {
        captureSentryError(err, {
          area: "chat",
          action: "load_earlier_messages",
          extra: { target, sessionId: currentSessionId },
        });
        set((s) => {
          s.loadingEarlierMessages = false;
        });
      }
    },

    deleteSession: async (sessionId: string) => {
      const target = useWorkspaceStore.getState().activeTarget();
      const api = await getTargetClient(target);
      const { error } = await api.DELETE("/v1/sessions/{id}", {
        params: { path: { id: sessionId } },
      });
      if (error) throw new Error(errorMessage(error));
      set((s) => {
        s.sessions = s.sessions.filter((x) => x.id !== sessionId);
        if (s.currentSessionId === sessionId) {
          s.currentSessionId = newId();
          s.messages = [];
          s.optimisticUser = null;
          s.activeTurn = null;
          s.queuedSteers = [];
          s.streaming = false;
        }
      });
    },

    newChat: () => {
      activeStreamAbort?.abort();
      activeStreamAbort = null;
      const nextSessionId = newId();
      set((s) => {
        s.currentSessionId = nextSessionId;
        s.messages = [];
        s.optimisticUser = null;
        s.activeTurn = null;
        s.queuedSteers = [];
        s.hasMoreMessages = false;
        s.nextBeforeSeq = null;
        s.streaming = false;
        s.error = null;
        s.sessionTokens = { contextTokens: 0, cachedTokens: 0, inputTokens: 0 };
      });
      syncSentryScopeContext({ sessionId: nextSessionId, contextTokens: 0 });
    },

    setSelectedModel: (modelId: string) => {
      const { models, currentSessionId, sessions, thinkingEffort } = get();
      const found = models.find((m) => m.id === modelId);
      if (!found) return;
      try {
        localStorage.setItem(MODEL_PREF_KEY, modelId);
      } catch {
        // ignore storage restrictions
      }
      set((s) => {
        s.selectedModel = found;
      });
      syncSentryScopeContext({ model: found.id });
      void persistSessionModelUpdate(currentSessionId, sessions, found.id, thinkingEffort);
    },

    setThinkingEffort: (effort: ThinkingLevel) => {
      const normalized = parseThinkingLevel(effort);
      const { currentSessionId, sessions, selectedModel } = get();
      try {
        localStorage.setItem(THINKING_PREF_KEY, normalized);
      } catch {
        // ignore storage restrictions
      }
      set((s) => {
        s.thinkingEffort = normalized;
      });
      syncSentryScopeContext({ thinkingEffort: normalized });
      void persistSessionModelUpdate(currentSessionId, sessions, selectedModel?.id, normalized);
    },

    send: async (rawText: string, attachments: PlatformAttachmentInput[]) => {
      const text = rawText.trim();
      if (!text && attachments.length === 0) return false;

      const target = useWorkspaceStore.getState().activeTarget();
      const workspaceUri = useWorkspaceStore.getState().activePath();
      const { currentSessionId, selectedModel, thinkingEffort, streaming } = get();

      set((s) => {
        s.error = null;
      });

      let startedLocalTurn = false;
      try {
        const api = await getTargetClient(target);
        const uploadedAttachments: AttachmentRefDto[] = [];
        const userAttViews: AttachmentView[] = [];
        for (const att of attachments) {
          if (!att.file) continue;
          const ref = await uploadBinaryFile(api, {
            workspaceUri,
            sessionId: currentSessionId,
            name: att.name,
            width: att.width,
            height: att.height,
            mime: att.mime || "application/octet-stream",
            body: att.file,
          });
          uploadedAttachments.push(ref);
          userAttViews.push({
            name: ref.name,
            uploadKey: ref.uploadKey,
            mime: ref.mime,
            isImage: att.isImage,
          });
        }

        const optimisticId = `opt-${newId()}`;

        if (streaming) {
          const promptText = text || "Continue";
          const { data: sendRes, error: sendErr } = await api.POST("/v1/chat/send", {
            body: {
              sessionId: currentSessionId,
              workspaceUri,
              text: promptText,
              clientMessageId: optimisticId,
              attachments: uploadedAttachments,
              model: selectedModel?.id,
              thinkingLevel: thinkingEffort,
            },
          });
          if (sendErr) {
            throw new Error(errorMessage(sendErr));
          }
          if (sendRes?.disposition === "queued" || sendRes?.disposition === "handled") {
            return true;
          }
          activeStreamAbort?.abort();
          activeStreamAbort = null;
          set((s) => beginOptimisticTurn(s, optimisticId, promptText, userAttViews, true));
          const ac = new AbortController();
          activeStreamAbort = ac;
          let sawTurnDone = false;
          startedLocalTurn = true;
          await attachSessionStream(
            target,
            currentSessionId,
            (ev) => {
              if (ev.type === "turn_done") sawTurnDone = true;
              applyUiEvent(currentSessionId, ev);
            },
            ac.signal,
            false,
          );
          if (
            !ac.signal.aborted &&
            !sawTurnDone &&
            get().currentSessionId === currentSessionId
          ) {
            await get().selectSession(currentSessionId);
          }
          return true;
        }

        startedLocalTurn = true;
        set((s) => beginOptimisticTurn(s, optimisticId, text, userAttViews, false));

        const ac = new AbortController();
        activeStreamAbort = ac;
        let sawTurnDone = false;

        await streamChat(
          target,
          {
            sessionId: currentSessionId,
            workspaceUri,
            text,
            clientMessageId: optimisticId,
            attachments: uploadedAttachments,
            model: selectedModel?.id,
            thinkingLevel: thinkingEffort,
          },
          (ev) => {
            if (ev.type === "turn_done") sawTurnDone = true;
            applyUiEvent(currentSessionId, ev);
          },
          ac.signal,
        );
        if (
          !ac.signal.aborted &&
          !sawTurnDone &&
          get().currentSessionId === currentSessionId
        ) {
          await get().selectSession(currentSessionId);
        }
        return true;
      } catch (e) {
        captureSentryError(e, {
          area: "chat",
          action: "send_turn",
          extra: {
            target,
            sessionId: currentSessionId,
            model: selectedModel?.id,
            thinkingEffort,
            attachments: attachments.length,
          },
        });
        const msg = errorMessage(e);
        set((s) => {
          if (startedLocalTurn) {
            s.streaming = false;
            s.queuedSteers = [];
            if (s.optimisticUser) {
              s.messages.push(s.optimisticUser);
              s.optimisticUser = null;
            }
            if (s.activeTurn) {
              s.activeTurn.message.streaming = false;
              s.activeTurn.message.error = msg;
              s.messages.push(s.activeTurn.message);
              s.activeTurn = null;
            } else {
              s.error = msg;
            }
          } else {
            s.error = msg;
          }
        });
        return false;
      }
    },

    cancel: async () => {
      const { currentSessionId } = get();
      const target = useWorkspaceStore.getState().activeTarget();
      activeStreamAbort?.abort();
      activeStreamAbort = null;
      const api = await getTargetClient(target);
      await api
        .POST("/v1/chat/abort", { body: { sessionId: currentSessionId } })
        .catch(() => undefined);
      set((s) => {
        s.streaming = false;
        s.queuedSteers = [];
        if (s.optimisticUser) {
          s.messages.push(s.optimisticUser);
          s.optimisticUser = null;
        }
        commitActiveTurnToMessages(s, true);
      });
    },

    applySessionSummary: (summary: SessionSummaryDto) => {
      const activeUri = useWorkspaceStore.getState().activePath();
      if (summary.workspaceUri !== activeUri) return;
      set((s) => {
        const idx = s.sessions.findIndex((x) => x.id === summary.id);
        if (idx >= 0) {
          s.sessions[idx] = summary;
        } else {
          s.sessions.unshift(summary);
        }
        s.sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      });
    },

    removeSessionFromList: (sessionId: string) => {
      set((s) => {
        s.sessions = s.sessions.filter((x) => x.id !== sessionId);
      });
    },

    applyBudgetDto: (dto: BudgetStatusDto) => {
      set((s) => {
        s.budget = dto;
      });
    },

    dismissError: () => {
      set((s) => {
        s.error = null;
      });
    },

    reset: () => {
      activeStreamAbort?.abort();
      activeStreamAbort = null;
      set((s) => {
        s.sessions = [];
        s.sessionsNextCursor = null;
        s.loadingMoreSessions = false;
        s.currentSessionId = newId();
        s.messages = [];
        s.optimisticUser = null;
        s.activeTurn = null;
        s.queuedSteers = [];
        s.renderKeys = {};
        s.hasMoreMessages = false;
        s.nextBeforeSeq = null;
        s.loadingEarlierMessages = false;
        s.streaming = false;
        s.limits = null;
        s.budget = null;
        s.sessionTokens = { contextTokens: 0, cachedTokens: 0, inputTokens: 0 };
        s.error = null;
      });
    },
  })),
);

registerAuthResetHandler(() => useChatStore.getState().reset());

registerDiffFetcher(async (toolCallId) => {
  const sessionId = useChatStore.getState().currentSessionId;
  const target = useWorkspaceStore.getState().activeTarget();
  const api = await getTargetClient(target);
  const { data, error } = await api.GET("/v1/sessions/{id}/diffs/{toolCallId}", {
    params: { path: { id: sessionId, toolCallId } },
  });
  if (error || !data) {
    throw new Error(errorMessage(error ?? "Failed to load diff"));
  }
  return data as FileDiffDocument;
});

function applyUiEvent(sessionId: string, uEv: UiStreamEventDto): void {
  const state = useChatStore.getState();
  if (state.currentSessionId !== sessionId) return;

  useChatStore.setState((draft) => {
    switch (uEv.type) {
      case "turn_sync": {
        seedDiffCache(uEv.diffs ?? {});
        if (uEv.messages && uEv.messages.length > 0) {
          const incoming = uEv.messages;
          const anchorIdx = draft.messages.findIndex((m) => m.id === incoming[0]!.id);
          draft.messages =
            anchorIdx > 0
              ? [...draft.messages.slice(0, anchorIdx), ...incoming]
              : incoming;
          if (
            draft.optimisticUser &&
            incoming
              .slice(-2)
              .some(
                (m) =>
                  m.role === "user" &&
                  (m.text ?? "") === (draft.optimisticUser?.text ?? ""),
              )
          ) {
            draft.optimisticUser = null;
          }
        }
        draft.activeTurn = uEv.activeTurn
          ? { rev: (draft.activeTurn?.rev ?? 0) + 1, message: uEv.activeTurn }
          : null;
        draft.queuedSteers = uEv.steering ?? [];
        draft.streaming = uEv.isRunning;
        break;
      }
      case "turn_start": {
        draft.streaming = true;
        if (!draft.activeTurn) {
          draft.activeTurn = {
            rev: 1,
            message: {
              id: uEv.messageId,
              role: "assistant",
              ts: uEv.ts,
              attachments: [],
              items: [
                { type: "work", id: uEv.workId, active: true, stopped: false },
              ],
              streaming: true,
            },
          };
        } else if (!hasTurnContent(draft.activeTurn.message)) {
          draft.activeTurn.message.id = uEv.messageId;
          draft.activeTurn.message.ts = uEv.ts;
          draft.activeTurn.message.items = [
            { type: "work", id: uEv.workId, active: true, stopped: false },
          ];
        } else {
          commitActiveTurnToMessages(draft, false);
          draft.activeTurn = {
            rev: 1,
            message: {
              id: uEv.messageId,
              role: "assistant",
              ts: uEv.ts,
              attachments: [],
              items: [
                { type: "work", id: uEv.workId, active: true, stopped: false },
              ],
              streaming: true,
            },
          };
        }
        break;
      }
      case "user_committed": {
        if (draft.activeTurn && hasTurnContent(draft.activeTurn.message)) {
          commitActiveTurnToMessages(draft, false);
        }
        if (draft.optimisticUser) {
          draft.messages.push(draft.optimisticUser);
          draft.optimisticUser = null;
        } else if (
          uEv.message &&
          !draft.messages.some((m) => m.id === uEv.message!.id)
        ) {
          draft.messages.push(uEv.message);
        }
        break;
      }
      case "queue_updated": {
        draft.queuedSteers = uEv.steering ?? [];
        break;
      }
      case "diff_ready": {
        seedDiffCache({ [uEv.toolCallId]: uEv.diff });
        break;
      }
      case "file_written": {
        useArtifactsStore.getState().fileWritten(uEv.path);
        break;
      }
      case "usage_updated": {
        draft.sessionTokens = {
          contextTokens: uEv.usage.contextTokens,
          cachedTokens: uEv.usage.cachedTokens,
          inputTokens: uEv.usage.inputTokens,
        };
        syncSentryScopeContext({ contextTokens: uEv.usage.contextTokens });
        break;
      }
      case "turn_done": {
        draft.streaming = false;
        draft.queuedSteers = [];
        if (draft.optimisticUser) {
          draft.messages.push(draft.optimisticUser);
          draft.optimisticUser = null;
        }
        commitActiveTurnToMessages(draft, uEv.aborted);
        break;
      }
      default: {
        if (uEv.type === "turn_error") {
          captureSentryMessage(uEv.message, {
            area: "chat",
            action: "turn_error",
            level: "error",
            extra: { sessionId },
          });
        }
        if (!draft.activeTurn) {
          draft.activeTurn = {
            rev: 1,
            message: {
              id: `bot-${newId()}`,
              role: "assistant",
              ts: Date.now(),
              attachments: [],
              items: [
                {
                  type: "work",
                  id: `work-${newId()}`,
                  active: true,
                  stopped: false,
                },
              ],
              streaming: true,
            },
          };
        }
        draft.activeTurn.rev += 1;
        applyUiStreamEvent(draft.activeTurn.message, uEv);
        break;
      }
    }
  });
}
