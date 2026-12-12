import type {
  AttachmentRefDto,
  BudgetStatusDto,
  ClientLimitsDto,
  ModelOptionDto,
  SessionSummaryDto,
  ThinkingLevel,
  UiStreamEventDto,
  UploadRefDto,
} from "@orch/api-client";
import {
  DEFAULT_MODEL_ID,
  applyUiStreamEvent,
  toModelOptionDtos,
} from "@orch/protocol";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { registerDiffFetcher, seedDiffCache, type FileDiffDocument } from "./diffs";
import type { PlatformAttachmentInput } from "./native";
import {
  attachSessionStream,
  authorizedFetch,
  errorMessage,
  getTargetClient,
  newId,
  streamChat,
} from "./transport";
import type {
  AttachmentView,
  BudgetView,
  ChatMessageView,
  UiModelOption,
} from "./viewTypes";
import { useWorkspaceStore } from "./workspaces";

const MODEL_PREF_KEY = "orch.chat.model";
const THINKING_PREF_KEY = "orch.chat.thinking";

function toBudgetView(b: BudgetStatusDto): BudgetView {
  const dt = new Date(`${b.monthStart}T00:00:00Z`);
  dt.setUTCMonth(dt.getUTCMonth() + 1);
  return {
    costUsd: b.spentUsd,
    limitUsd: b.limitUsd,
    period: "month",
    resetsOn: dt.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    allowed: !b.exceeded,
  };
}

function toUiModels(list: ModelOptionDto[]): UiModelOption[] {
  return list.map((m) => ({
    id: m.id,
    provider: m.provider,
    name: m.name,
    reasoning: m.reasoning,
    supportsImages: m.vision,
    contextWindow: m.contextWindow,
    maxTokens: m.maxTokens,
    thinkingEfforts: m.thinkingLevels.filter((t) => t !== "off"),
  }));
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
  models: UiModelOption[];
  selectedModel: UiModelOption | null;
  thinkingEffort: string;
  limits: ClientLimitsDto | null;
  budget: BudgetView | null;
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
  setThinkingEffort: (effort: string) => void;
  send: (text: string, attachments: PlatformAttachmentInput[]) => Promise<boolean>;
  cancel: () => Promise<void>;
  applySessionSummary: (summary: SessionSummaryDto) => void;
  removeSessionFromList: (sessionId: string) => void;
  applyBudgetDto: (budget: BudgetStatusDto) => void;
  dismissError: () => void;
}

let activeStreamAbort: AbortController | null = null;

function defaultModels(): UiModelOption[] {
  return toUiModels(toModelOptionDtos());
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
    thinkingEffort: readSavedPref(THINKING_PREF_KEY, "medium"),
    limits: null,
    budget: null,
    sessionTokens: { contextTokens: 0, cachedTokens: 0, inputTokens: 0 },
    error: null,

    initialize: async () => {
      const target = useWorkspaceStore.getState().activeTarget();
      const workspaceUri = useWorkspaceStore.getState().activePath();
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

        const uiModels = toUiModels(boot.models);
        const savedModelId = readSavedPref(MODEL_PREF_KEY, DEFAULT_MODEL_ID);
        const selected =
          uiModels.find((m) => m.id === savedModelId) ?? uiModels[0] ?? null;

        set((s) => {
          s.models = uiModels;
          s.selectedModel = selected;
          s.limits = boot.limits;
          s.budget = toBudgetView(boot.budget);
        });
      } catch (e) {
        set((s) => {
          s.error = errorMessage(e);
        });
      }

      // Reset current conversation view on workspace change and load sessions list
      activeStreamAbort?.abort();
      activeStreamAbort = null;
      set((s) => {
        s.currentSessionId = newId();
        s.messages = [];
        s.optimisticUser = null;
        s.activeTurn = null;
        s.queuedSteers = [];
        s.hasMoreMessages = false;
        s.nextBeforeSeq = null;
        s.streaming = false;
        s.sessionTokens = { contextTokens: 0, cachedTokens: 0, inputTokens: 0 };
      });
      await get().refreshSessions();
      void workspaceUri;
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
      } catch {
        // non-fatal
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
        const { data: page, error } = await api.GET("/v1/sessions", {
          params: {
            query: { workspaceUri, limit: 40, cursor: sessionsNextCursor },
          },
        });
        if (error || !page) throw new Error("Failed to load more sessions");

        set((s) => {
          s.sessions = [...s.sessions, ...page.sessions];
          s.sessionsNextCursor = page.nextCursor ?? null;
          s.loadingMoreSessions = false;
        });
      } catch {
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

      try {
        const api = await getTargetClient(target);
        const { data: hist, error } = await api.GET("/v1/sessions/{id}/history", {
          params: { path: { id: sessionId }, query: { limit: 200 } },
        });
        if (error || !hist) {
          throw new Error(errorMessage(error ?? "Failed to load conversation"));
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

        if (hist.isRunning) {
          const ac = new AbortController();
          activeStreamAbort = ac;
          void attachSessionStream(
            target,
            sessionId,
            (ev) => applyUiEvent(sessionId, ev),
            ac.signal,
          )
            .then(async () => {
              if (ac.signal.aborted || get().currentSessionId !== sessionId) return;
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
            .catch(() => undefined);
        }
      } catch (e) {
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
        const { data: hist, error } = await api.GET("/v1/sessions/{id}/history", {
          params: {
            path: { id: currentSessionId },
            query: { limit: 200, before: nextBeforeSeq },
          },
        });
        if (error || !hist) throw new Error("Failed to load earlier messages");

        seedDiffCache(hist.diffs ?? {});
        set((s) => {
          s.messages = [...(hist.messages ?? []), ...s.messages];
          s.hasMoreMessages = hist.hasMore;
          s.nextBeforeSeq = hist.nextBefore ?? null;
          s.loadingEarlierMessages = false;
        });
      } catch {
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
      set((s) => {
        s.currentSessionId = newId();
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
    },

    setSelectedModel: (modelId: string) => {
      const found = get().models.find((m) => m.id === modelId);
      if (!found) return;
      try {
        localStorage.setItem(MODEL_PREF_KEY, modelId);
      } catch {
        // ignore
      }
      set((s) => {
        s.selectedModel = found;
      });
    },

    setThinkingEffort: (effort: string) => {
      try {
        localStorage.setItem(THINKING_PREF_KEY, effort);
      } catch {
        // ignore
      }
      set((s) => {
        s.thinkingEffort = effort;
      });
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
        // Upload files to active workspace runtime first
        const uploadedAttachments: AttachmentRefDto[] = [];
        const userAttViews: AttachmentView[] = [];
        for (const att of attachments) {
          if (!att.file) continue;
          const buf = await att.file.arrayBuffer();
          const qs = new URLSearchParams({
            workspaceUri,
            sessionId: currentSessionId,
            name: att.name,
          });
          if (att.width) qs.set("width", String(att.width));
          if (att.height) qs.set("height", String(att.height));
          const resp = await authorizedFetch(target, `/v1/uploads?${qs.toString()}`, {
            method: "POST",
            headers: { "Content-Type": att.mime || "application/octet-stream" },
            body: buf,
          });
          if (!resp.ok) {
            throw new Error(`Upload failed (${resp.status})`);
          }
          const ref = (await resp.json()) as UploadRefDto;
          uploadedAttachments.push({
            uploadKey: ref.uploadKey,
            name: ref.name,
            mime: ref.mime,
            sizeBytes: ref.sizeBytes,
            width: ref.width ?? null,
            height: ref.height ?? null,
          });
          userAttViews.push({
            name: ref.name,
            uploadKey: ref.uploadKey,
            mime: ref.mime,
            isImage: att.isImage,
          });
        }

        if (streaming) {
          const promptText = text || "Continue";
          const api = await getTargetClient(target);
          const { data: sendRes, error: sendErr } = await api.POST("/v1/chat/send", {
            body: {
              sessionId: currentSessionId,
              workspaceUri,
              text: promptText,
              attachments: uploadedAttachments,
              model: selectedModel?.id,
              thinkingLevel: (thinkingEffort || "medium") as ThinkingLevel,
            },
          });
          if (sendErr) {
            throw new Error(errorMessage(sendErr));
          }
          if (sendRes?.disposition === "queued" || sendRes?.disposition === "handled") {
            return true;
          }
          // Prior server run already settled and pi started this new prompt: close any
          // stale local turn and attach to the active stream via turn_sync.
          activeStreamAbort?.abort();
          activeStreamAbort = null;
          const optimisticId = `opt-${newId()}`;
          set((s) => {
            s.queuedSteers = [];
            if (s.optimisticUser) {
              s.messages.push(s.optimisticUser);
              s.optimisticUser = null;
            }
            commitActiveTurnToMessages(s, false);
            s.streaming = true;
            s.optimisticUser = {
              id: optimisticId,
              role: "user",
              ts: Date.now(),
              text: promptText,
              attachments: userAttViews,
              items: [],
            };
            s.activeTurn = {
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
          });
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
        const optimisticId = `opt-${newId()}`;
        set((s) => {
          s.streaming = true;
          s.optimisticUser = {
            id: optimisticId,
            role: "user",
            ts: Date.now(),
            text,
            attachments: userAttViews,
            items: [],
          };
          s.activeTurn = {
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
        });

        const ac = new AbortController();
        activeStreamAbort = ac;
        let sawTurnDone = false;

        await streamChat(
          target,
          {
            sessionId: currentSessionId,
            workspaceUri,
            text,
            attachments: uploadedAttachments,
            model: selectedModel?.id,
            thinkingLevel: (thinkingEffort || "medium") as ThinkingLevel,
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
        s.budget = toBudgetView(dto);
      });
    },

    dismissError: () => {
      set((s) => {
        s.error = null;
      });
    },
  })),
);

registerDiffFetcher(async (toolCallId) => {
  const sessionId = useChatStore.getState().currentSessionId;
  const target = useWorkspaceStore.getState().activeTarget();
  const api = await getTargetClient(target);
  const { data } = await api.GET("/v1/sessions/{id}/diffs/{toolCallId}", {
    params: { path: { id: sessionId, toolCallId } },
  });
  return (data as FileDiffDocument | undefined) ?? null;
});

function applyUiEvent(sessionId: string, uEv: UiStreamEventDto): void {
  const state = useChatStore.getState();
  if (state.currentSessionId !== sessionId) return;

  useChatStore.setState((draft) => {
    switch (uEv.type) {
      case "turn_sync": {
        seedDiffCache(uEv.diffs ?? {});
        const incoming = uEv.messages ?? [];
        const anchorIdx =
          incoming.length > 0
            ? draft.messages.findIndex((m) => m.id === incoming[0]!.id)
            : -1;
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
