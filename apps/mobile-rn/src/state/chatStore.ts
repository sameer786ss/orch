import type {
  ApprovalDecision,
  AttachmentInputDto,
  InteractionDto,
  ModelOptionDto,
  RunInfoDto,
  ThinkingLevel,
  ThreadSummaryDto,
  TimelineBlockDto,
  UserEventDto,
} from "@orch/api-client";
import { DEFAULT_MODEL_ID, DEFAULT_THINKING_LEVEL } from "@orch/protocol";
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { api, errorMessage } from "../api/client";
import { registerAuthResetHandler } from "../auth/authReset";
import { useAuthStore } from "../auth/authStore";
import { preferences } from "../storage/preferences";
import { addSentryBreadcrumb, captureSentryError } from "../telemetry/sentry";
import { queryClient, queryKeys } from "./queryClient";
import {
  getActiveWorkspace,
  useBootstrapQuery,
  useWorkspaceSelection,
  warmWorkspaceInBackground,
} from "./workspaceStore";

export function isRunActive(run: RunInfoDto | null | undefined): boolean {
  return run?.status === "running" || run?.status === "waiting_interaction";
}

export function resolveThinkingEffort(
  model: ModelOptionDto | null | undefined,
  preferred: ThinkingLevel | null | undefined,
): ThinkingLevel {
  if (!model || model.thinkingLevels.length === 0) return DEFAULT_THINKING_LEVEL;
  if (preferred && model.thinkingLevels.includes(preferred)) return preferred;
  if (model.thinkingLevels.includes(DEFAULT_THINKING_LEVEL)) return DEFAULT_THINKING_LEVEL;
  return model.thinkingLevels[0] ?? DEFAULT_THINKING_LEVEL;
}

function upsertThreadInCache(thread: ThreadSummaryDto): void {
  queryClient.setQueryData<ThreadSummaryDto[]>(queryKeys.threads, (prev) => {
    const list = prev ? [...prev] : [];
    const idx = list.findIndex((t) => t.id === thread.id);
    if (idx >= 0) {
      list[idx] = thread;
    } else {
      list.unshift(thread);
    }
    list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    return list;
  });
}

function removeThreadFromCache(threadId: string): void {
  queryClient.setQueryData<ThreadSummaryDto[]>(queryKeys.threads, (prev) =>
    (prev ?? []).filter((t) => t.id !== threadId),
  );
}

function upsertBlock(blocks: TimelineBlockDto[], nextBlock: TimelineBlockDto): void {
  const idx = blocks.findIndex((b) => b.id === nextBlock.id);
  if (idx >= 0) {
    blocks[idx] = nextBlock;
  } else {
    blocks.push(nextBlock);
    blocks.sort((a, b) => a.seq - b.seq);
  }
}

interface ChatState {
  currentThreadId: string | null;
  thread: ThreadSummaryDto | null;
  activeRun: RunInfoDto | null;
  blocks: TimelineBlockDto[];
  pendingInteractions: InteractionDto[];
  submittingInteractions: Record<string, boolean>;
  appliedSeq: number;
  promptTokens: number;
  contextWindow: number;
  selectedModelId: string;
  thinkingLevel: ThinkingLevel;
  loadingThread: boolean;
  loadFailed: boolean;
  sending: boolean;
  compacting: boolean;
  error: string | null;
}

interface ChatActions {
  newChat: () => void;
  selectThread: (threadId: string) => Promise<void>;
  refreshCurrentThread: () => Promise<void>;
  send: (opts: { text: string; attachments?: AttachmentInputDto[] }) => Promise<void>;
  cancel: () => Promise<void>;
  deleteThread: (threadId: string) => Promise<void>;
  respondInteraction: (
    interactionId: string,
    body: { decision?: ApprovalDecision; answer?: string },
  ) => Promise<void>;
  setModel: (modelId: string) => void;
  setThinkingLevel: (level: ThinkingLevel) => void;
  clearError: () => void;
  applyStreamEvent: (ev: UserEventDto) => void;
  reset: () => void;
}

const initialModel = preferences.getModelId() || DEFAULT_MODEL_ID;
const initialThinking = preferences.getThinkingEffort() ?? DEFAULT_THINKING_LEVEL;

const INITIAL_STATE: ChatState = {
  currentThreadId: null,
  thread: null,
  activeRun: null,
  blocks: [],
  pendingInteractions: [],
  submittingInteractions: {},
  appliedSeq: 0,
  promptTokens: 0,
  contextWindow: 0,
  selectedModelId: initialModel,
  thinkingLevel: initialThinking,
  loadingThread: false,
  loadFailed: false,
  sending: false,
  compacting: false,
  error: null,
};

let modelPatchSeq = 0;
let thinkingPatchSeq = 0;

export const useChatStore = create(
  immer<ChatState & ChatActions>((set, get) => ({
    ...INITIAL_STATE,

    newChat: () => {
      set((s) => {
        s.currentThreadId = null;
        s.thread = null;
        s.activeRun = null;
        s.blocks = [];
        s.pendingInteractions = [];
        s.submittingInteractions = {};
        s.appliedSeq = 0;
        s.promptTokens = 0;
        s.contextWindow = 0;
        s.loadingThread = false;
        s.loadFailed = false;
        s.compacting = false;
        s.error = null;
      });
    },

    selectThread: async (threadId) => {
      const cleanId = threadId.trim();
      if (!cleanId) return;
      set((s) => {
        s.currentThreadId = cleanId;
        s.loadingThread = true;
        s.loadFailed = false;
        s.error = null;
      });

      try {
        const { data, error } = await api.GET("/v1/threads/{id}", {
          params: { path: { id: cleanId } },
        });
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to load conversation"));
        }
        if (get().currentThreadId !== cleanId) return;

        upsertThreadInCache(data.thread);
        useWorkspaceSelection.getState().setSelectedWorkspace({
          workspaceUri: data.thread.workspaceUri,
          label: data.thread.workspaceLabel,
        });
        warmWorkspaceInBackground(data.thread.workspaceUri);

        set((s) => {
          s.thread = data.thread;
          s.activeRun = data.activeRun;
          s.blocks = data.blocks;
          s.pendingInteractions = data.pendingInteractions;
          s.appliedSeq = data.snapshotSeq;
          s.promptTokens = data.thread.lastPromptTokens;
          s.contextWindow = 0;
          s.selectedModelId = data.thread.modelId;
          s.thinkingLevel = data.thread.thinkingLevel;
          s.compacting = data.blocks.some(
            (b) => b.kind === "compaction" && b.status === "running",
          );
          s.loadingThread = false;
          s.loadFailed = false;
          s.error =
            data.activeRun?.status === "failed"
              ? (data.activeRun.errorMessage ?? "Run failed")
              : null;
        });
      } catch (err) {
        if (get().currentThreadId !== cleanId) return;
        const msg = errorMessage(err);
        captureSentryError(err, { area: "chat", action: "select_thread" });
        set((s) => {
          s.loadingThread = false;
          s.loadFailed = true;
          s.error = msg;
        });
      }
    },

    refreshCurrentThread: async () => {
      const id = get().currentThreadId;
      if (!id) return;
      await get().selectThread(id);
    },

    send: async ({ text, attachments = [] }) => {
      const trimmed = text.trim();
      if (!trimmed && attachments.length === 0) return;
      if (get().sending) return;

      const targetThreadBefore = get().currentThreadId;
      set((s) => {
        s.sending = true;
        s.error = null;
      });

      let activeThreadId = targetThreadBefore;
      try {
        const { selectedModelId, thinkingLevel, activeRun } = get();

        if (!activeThreadId) {
          const ws = getActiveWorkspace();
          const { data: created, error } = await api.POST("/v1/threads", {
            body: {
              workspaceUri: ws.workspaceUri,
              workspaceLabel: ws.label,
              modelId: selectedModelId,
              thinkingLevel,
            },
          });
          if (error || !created) {
            throw new Error(errorMessage(error ?? "Failed to create thread"));
          }
          activeThreadId = created.id;
          upsertThreadInCache(created);
          set((s) => {
            if (s.currentThreadId === targetThreadBefore) {
              s.currentThreadId = created.id;
              s.thread = created;
            }
          });
        }

        if (isRunActive(activeRun)) {
          addSentryBreadcrumb("chat", "steer active run", { threadId: activeThreadId });
          const { error } = await api.POST("/v1/threads/{id}/steer", {
            params: { path: { id: activeThreadId } },
            body: { text: trimmed, attachments },
          });
          if (error) throw new Error(errorMessage(error));
          set((s) => {
            s.sending = false;
          });
          return;
        }

        const seqBeforeRun = get().appliedSeq;
        addSentryBreadcrumb("chat", "start run", { threadId: activeThreadId });
        const { data, error } = await api.POST("/v1/threads/{id}/runs", {
          params: { path: { id: activeThreadId } },
          body: {
            text: trimmed,
            attachments,
            modelId: selectedModelId,
            thinkingLevel,
          },
        });
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to start run"));
        }

        set((s) => {
          if (s.currentThreadId === activeThreadId) {
            if (s.appliedSeq === seqBeforeRun || !s.activeRun) {
              s.activeRun = data.run;
            }
            upsertBlock(s.blocks, data.userBlock);
          }
          s.sending = false;
        });
      } catch (err) {
        const msg = errorMessage(err);
        captureSentryError(err, { area: "chat", action: "send" });
        set((s) => {
          s.sending = false;
          if (s.currentThreadId === activeThreadId || s.currentThreadId === targetThreadBefore) {
            s.error = msg;
          }
        });
        throw err;
      }
    },

    cancel: async () => {
      const runId = get().activeRun?.id;
      if (!runId) return;
      try {
        addSentryBreadcrumb("chat", "cancel run", { runId });
        const { error } = await api.POST("/v1/runs/{id}/cancel", {
          params: { path: { id: runId } },
        });
        if (error) throw new Error(errorMessage(error));
      } catch (err) {
        set((s) => {
          s.error = errorMessage(err);
        });
      }
    },

    deleteThread: async (threadId) => {
      const { error } = await api.DELETE("/v1/threads/{id}", {
        params: { path: { id: threadId } },
      });
      if (error) throw new Error(errorMessage(error));
      removeThreadFromCache(threadId);
      if (get().currentThreadId === threadId) {
        get().newChat();
      }
    },

    respondInteraction: async (interactionId, body) => {
      if (get().submittingInteractions[interactionId]) return;
      set((s) => {
        s.submittingInteractions[interactionId] = true;
      });
      try {
        const { error } = await api.POST("/v1/interactions/{id}/respond", {
          params: { path: { id: interactionId } },
          body,
        });
        if (error) throw new Error(errorMessage(error));
        set((s) => {
          s.pendingInteractions = s.pendingInteractions.filter((i) => i.id !== interactionId);
          delete s.submittingInteractions[interactionId];
        });
        if (
          body.decision === "always_allow_command" ||
          body.decision === "always_allow_workspace"
        ) {
          void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
        }
      } catch (err) {
        set((s) => {
          delete s.submittingInteractions[interactionId];
          s.error = errorMessage(err);
        });
      }
    },

    setModel: (modelId) => {
      preferences.setModelId(modelId);
      set((s) => {
        s.selectedModelId = modelId;
      });
      const threadId = get().currentThreadId;
      if (!threadId) return;
      const seq = ++modelPatchSeq;
      void api
        .PATCH("/v1/threads/{id}", {
          params: { path: { id: threadId } },
          body: { modelId },
        })
        .then(({ data, error }) => {
          if (seq !== modelPatchSeq || get().currentThreadId !== threadId) return;
          if (error) {
            set((s) => {
              s.error = errorMessage(error);
            });
            return;
          }
          if (data) upsertThreadInCache(data);
        })
        .catch((err) => {
          if (seq !== modelPatchSeq || get().currentThreadId !== threadId) return;
          set((s) => {
            s.error = errorMessage(err);
          });
        });
    },

    setThinkingLevel: (level) => {
      preferences.setThinkingEffort(level);
      set((s) => {
        s.thinkingLevel = level;
      });
      const threadId = get().currentThreadId;
      if (!threadId) return;
      const seq = ++thinkingPatchSeq;
      void api
        .PATCH("/v1/threads/{id}", {
          params: { path: { id: threadId } },
          body: { thinkingLevel: level },
        })
        .then(({ data, error }) => {
          if (seq !== thinkingPatchSeq || get().currentThreadId !== threadId) return;
          if (error) {
            set((s) => {
              s.error = errorMessage(error);
            });
            return;
          }
          if (data) upsertThreadInCache(data);
        })
        .catch((err) => {
          if (seq !== thinkingPatchSeq || get().currentThreadId !== threadId) return;
          set((s) => {
            s.error = errorMessage(err);
          });
        });
    },

    clearError: () => {
      set((s) => {
        s.error = null;
      });
    },

    applyStreamEvent: (ev) => {
      if (ev.type === "thread_created" || ev.type === "thread_updated") {
        upsertThreadInCache(ev.thread);
        set((s) => {
          if (s.currentThreadId === ev.thread.id) {
            s.thread = ev.thread;
            s.promptTokens = ev.thread.lastPromptTokens;
            s.selectedModelId = ev.thread.modelId;
            s.thinkingLevel = ev.thread.thinkingLevel;
          }
        });
        return;
      }

      if (ev.type === "thread_deleted") {
        removeThreadFromCache(ev.threadId);
        if (get().currentThreadId === ev.threadId) {
          get().newChat();
        }
        return;
      }

      if (!("threadId" in ev)) return;
      if (get().currentThreadId !== ev.threadId) return;
      if (ev.seq > 0 && ev.seq <= get().appliedSeq) return;

      set((s) => {
        if (ev.seq > 0) {
          s.appliedSeq = ev.seq;
        }
        switch (ev.type) {
          case "run_started":
            s.activeRun = ev.run;
            s.error = null;
            break;
          case "run_finished":
            s.activeRun = ev.run;
            s.compacting = false;
            if (ev.run.status === "failed") {
              s.error = ev.run.errorMessage ?? "Run failed";
            }
            break;
          case "block_started":
          case "block_finished":
            upsertBlock(s.blocks, ev.block);
            break;
          case "block_delta": {
            const block = s.blocks.find((b) => b.id === ev.blockId);
            if (block && block.kind === "response") {
              block.text += ev.delta;
            }
            break;
          }
          case "worked_item_started":
          case "worked_item_finished": {
            const block = s.blocks.find((b) => b.id === ev.blockId);
            if (block && block.kind === "worked") {
              const idx = block.items.findIndex((i) => i.id === ev.item.id);
              if (idx >= 0) {
                block.items[idx] = ev.item;
              } else {
                block.items.push(ev.item);
              }
            }
            break;
          }
          case "worked_item_delta": {
            const block = s.blocks.find((b) => b.id === ev.blockId);
            if (block && block.kind === "worked") {
              const item = block.items.find((i) => i.id === ev.itemId);
              if (item && item.type === "thought") {
                item.text += ev.delta;
              }
            }
            break;
          }
          case "interaction_required":
            if (!s.pendingInteractions.some((i) => i.id === ev.interaction.id)) {
              s.pendingInteractions.push(ev.interaction);
            }
            if (s.activeRun) {
              s.activeRun.status = "waiting_interaction";
            }
            break;
          case "interaction_resolved":
            s.pendingInteractions = s.pendingInteractions.filter(
              (i) => i.id !== ev.interaction.id,
            );
            delete s.submittingInteractions[ev.interaction.id];
            if (
              s.activeRun &&
              s.pendingInteractions.length === 0 &&
              s.activeRun.status === "waiting_interaction"
            ) {
              s.activeRun.status = "running";
            }
            break;
          case "usage_updated":
            s.promptTokens = ev.promptTokens;
            s.contextWindow = ev.contextWindow;
            break;
          case "compaction_started":
            s.compacting = true;
            upsertBlock(s.blocks, ev.block);
            break;
          case "compaction_finished":
            s.compacting = false;
            upsertBlock(s.blocks, ev.block);
            if (ev.block.kind === "compaction" && ev.block.tokensAfter != null) {
              s.promptTokens = ev.block.tokensAfter;
              s.contextWindow = ev.block.contextWindow;
            }
            break;
        }
      });
    },

    reset: () => {
      set(() => ({
        ...INITIAL_STATE,
        selectedModelId: preferences.getModelId() || DEFAULT_MODEL_ID,
        thinkingLevel: preferences.getThinkingEffort() ?? DEFAULT_THINKING_LEVEL,
      }));
    },
  })),
);

registerAuthResetHandler(() => useChatStore.getState().reset());

export function useThreadsQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<ThreadSummaryDto[]>({
    queryKey: queryKeys.threads,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/threads");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load conversations"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 60_000,
  });
}

export function useSelectedModel() {
  const { data: bootstrap } = useBootstrapQuery();
  const models = bootstrap?.models ?? [];
  const selectedId = useChatStore((s) => s.selectedModelId);
  const selectedModel = models.find((m) => m.id === selectedId) ?? models[0] ?? null;
  return { models, selectedModel };
}
