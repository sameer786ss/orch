import type {
  ApprovalDecision,
  AttachmentInputDto,
  InteractionDto,
  RunInfoDto,
  ThinkingLevel,
  ThreadSummaryDto,
  TimelineBlockDto,
  ToolPolicyDto,
  UserEventDto,
} from "@orch/api-client";
import { DEFAULT_THINKING_LEVEL } from "@orch/protocol";
import { useMutation, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { queryClient, queryKeys } from "./queryClient";
import { addSentryBreadcrumb, captureSentryError } from "./sentry";
import { api, errorMessage } from "./transport";
import { getActiveWorkspace, useWorkspaceSelection } from "./workspaces";

export function isRunActive(run: RunInfoDto | null | undefined): boolean {
  return run?.status === "running" || run?.status === "waiting_interaction";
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

function upsertBlock(blocks: TimelineBlockDto[], nextBlock: TimelineBlockDto | null | undefined): void {
  if (!nextBlock || typeof nextBlock.id !== "string") return;
  const idx = blocks.findIndex((b) => b && b.id === nextBlock.id);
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
  appliedSeq: number;
  promptTokens: number;
  contextWindow: number;
  selectedModelId: string | null;
  thinkingLevel: ThinkingLevel;
  loadingThread: boolean;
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

const INITIAL_STATE: ChatState = {
  currentThreadId: null,
  thread: null,
  activeRun: null,
  blocks: [],
  pendingInteractions: [],
  appliedSeq: 0,
  promptTokens: 0,
  contextWindow: 0,
  selectedModelId: null,
  thinkingLevel: DEFAULT_THINKING_LEVEL,
  loadingThread: false,
  sending: false,
  compacting: false,
  error: null,
};

export const useChatStore = create(
  immer<ChatState & ChatActions>((set, get) => ({
    ...INITIAL_STATE,

    newChat: () => {
      useArtifactsStore.getState().dropWorkspaceTabs();
      set((s) => {
        s.currentThreadId = null;
        s.thread = null;
        s.activeRun = null;
        s.blocks = [];
        s.pendingInteractions = [];
        s.appliedSeq = 0;
        s.promptTokens = 0;
        s.compacting = false;
        s.error = null;
      });
    },

    selectThread: async (threadId: string) => {
      const cleanId = threadId.trim();
      if (!cleanId) return;
      const isSwitching = get().currentThreadId !== cleanId;
      if (isSwitching) {
        useArtifactsStore.getState().dropWorkspaceTabs();
      }
      set((s) => {
        s.currentThreadId = cleanId;
        s.loadingThread = true;
        s.error = null;
      });

      try {
        const { data, error } = await api.GET("/v1/threads/{id}", {
          params: { path: { id: cleanId } },
        });
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to load thread"));
        }
        if (get().currentThreadId !== cleanId) return;

        upsertThreadInCache(data.thread);
        useWorkspaceSelection.getState().setSelectedWorkspace({
          workspaceUri: data.thread.workspaceUri,
          label: data.thread.workspaceLabel,
        });

        set((s) => {
          const cleanBlocks = (data.blocks ?? []).filter(Boolean);
          s.thread = data.thread;
          s.activeRun = data.activeRun;
          s.blocks = cleanBlocks;
          s.pendingInteractions = data.pendingInteractions;
          s.appliedSeq = data.snapshotSeq;
          s.promptTokens = data.thread.lastPromptTokens;
          s.selectedModelId = data.thread.modelId;
          s.thinkingLevel = data.thread.thinkingLevel;
          s.compacting = cleanBlocks.some(
            (b) => b.kind === "compaction" && b.status === "running",
          );
          s.loadingThread = false;
          s.error =
            data.activeRun?.status === "failed"
              ? (data.activeRun.errorMessage ?? "Run failed")
              : null;
        });
      } catch (e) {
        if (get().currentThreadId !== cleanId) return;
        const msg = errorMessage(e);
        captureSentryError(e, { area: "chat", action: "select_thread" });
        set((s) => {
          s.loadingThread = false;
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

      set((s) => {
        s.sending = true;
        s.error = null;
      });

      try {
        let threadId = get().currentThreadId;
        const { selectedModelId, thinkingLevel, activeRun } = get();

        if (!threadId) {
          const ws = getActiveWorkspace();
          const { data: created, error } = await api.POST("/v1/threads", {
            body: {
              workspaceUri: ws?.workspaceUri,
              workspaceLabel: ws?.label,
              modelId: selectedModelId ?? undefined,
              thinkingLevel,
            },
          });
          if (error || !created) {
            throw new Error(errorMessage(error ?? "Failed to create thread"));
          }
          threadId = created.id;
          upsertThreadInCache(created);
          set((s) => {
            s.currentThreadId = created.id;
            s.thread = created;
          });
        }

        if (isRunActive(activeRun)) {
          addSentryBreadcrumb("chat", "steer active run", { threadId });
          const { error } = await api.POST("/v1/threads/{id}/steer", {
            params: { path: { id: threadId } },
            body: { text: trimmed, attachments },
          });
          if (error) {
            throw new Error(errorMessage(error));
          }
          set((s) => {
            s.sending = false;
          });
          return;
        }

        addSentryBreadcrumb("chat", "start run", { threadId });
        const { data, error } = await api.POST("/v1/threads/{id}/runs", {
          params: { path: { id: threadId } },
          body: {
            text: trimmed,
            attachments,
            modelId: selectedModelId ?? undefined,
            thinkingLevel,
          },
        });
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to start run"));
        }

        set((s) => {
          if (s.currentThreadId === threadId) {
            s.activeRun = data.run;
            upsertBlock(s.blocks, data.userBlock);
          }
          s.sending = false;
        });
      } catch (e) {
        const msg = errorMessage(e);
        captureSentryError(e, { area: "chat", action: "send" });
        set((s) => {
          s.sending = false;
          s.error = msg;
        });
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
      } catch (e) {
        set((s) => {
          s.error = errorMessage(e);
        });
      }
    },

    deleteThread: async (threadId: string) => {
      try {
        const { error } = await api.DELETE("/v1/threads/{id}", {
          params: { path: { id: threadId } },
        });
        if (error) throw new Error(errorMessage(error));
        removeThreadFromCache(threadId);
        if (get().currentThreadId === threadId) {
          get().newChat();
        }
      } catch (e) {
        set((s) => {
          s.error = errorMessage(e);
        });
      }
    },

    respondInteraction: async (interactionId, body) => {
      try {
        const { error } = await api.POST("/v1/interactions/{id}/respond", {
          params: { path: { id: interactionId } },
          body,
        });
        if (error) throw new Error(errorMessage(error));
        set((s) => {
          s.pendingInteractions = s.pendingInteractions.filter(
            (i) => i.id !== interactionId,
          );
        });
        if (body.decision === "always_allow_command" || body.decision === "always_allow_workspace") {
          void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
        }
      } catch (e) {
        set((s) => {
          s.error = errorMessage(e);
        });
      }
    },

    setModel: (modelId: string) => {
      set((s) => {
        s.selectedModelId = modelId;
      });
      const threadId = get().currentThreadId;
      if (threadId) {
        void api
          .PATCH("/v1/threads/{id}", {
            params: { path: { id: threadId } },
            body: { modelId },
          })
          .then(({ data }) => {
            if (data) upsertThreadInCache(data);
          });
      }
    },

    setThinkingLevel: (level: ThinkingLevel) => {
      set((s) => {
        s.thinkingLevel = level;
      });
      const threadId = get().currentThreadId;
      if (threadId) {
        void api
          .PATCH("/v1/threads/{id}", {
            params: { path: { id: threadId } },
            body: { thinkingLevel: level },
          })
          .then(({ data }) => {
            if (data) upsertThreadInCache(data);
          });
      }
    },

    clearError: () => {
      set((s) => {
        s.error = null;
      });
    },

    applyStreamEvent: (ev: UserEventDto) => {
      if (ev.type === "thread_created" || ev.type === "thread_updated") {
        upsertThreadInCache(ev.thread);
        set((s) => {
          if (s.currentThreadId === ev.thread.id) {
            s.thread = ev.thread;
            s.promptTokens = ev.thread.lastPromptTokens;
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
          case "run_started": {
            s.activeRun = ev.run;
            s.error = null;
            break;
          }
          case "run_finished": {
            s.activeRun = ev.run;
            s.compacting = false;
            if (ev.run.status === "failed") {
              s.error = ev.run.errorMessage ?? "Run failed";
            }
            break;
          }
          case "block_started":
          case "block_finished": {
            upsertBlock(s.blocks, ev.block);
            break;
          }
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
          case "interaction_required": {
            if (!s.pendingInteractions.some((i) => i.id === ev.interaction.id)) {
              s.pendingInteractions.push(ev.interaction);
            }
            if (s.activeRun) {
              s.activeRun.status = "waiting_interaction";
            }
            break;
          }
          case "interaction_resolved": {
            s.pendingInteractions = s.pendingInteractions.filter(
              (i) => i.id !== ev.interaction.id,
            );
            if (s.activeRun && s.pendingInteractions.length === 0 && s.activeRun.status === "waiting_interaction") {
              s.activeRun.status = "running";
            }
            break;
          }
          case "usage_updated": {
            s.promptTokens = ev.promptTokens;
            s.contextWindow = ev.contextWindow;
            break;
          }
          case "compaction_started": {
            s.compacting = true;
            upsertBlock(s.blocks, ev.block);
            break;
          }
          case "compaction_finished": {
            s.compacting = false;
            upsertBlock(s.blocks, ev.block);
            if (ev.block.kind === "compaction" && ev.block.tokensAfter != null) {
              s.promptTokens = ev.block.tokensAfter;
              s.contextWindow = ev.block.contextWindow;
            }
            break;
          }
        }
      });
    },

    reset: () => {
      set(() => ({ ...INITIAL_STATE }));
    },
  })),
);

registerAuthResetHandler(() => useChatStore.getState().reset());

export function useToolPoliciesQuery() {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<ToolPolicyDto[]>({
    queryKey: queryKeys.policies,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/policies");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load command policies"));
      }
      return data;
    },
    enabled: authStatus === "signedIn",
    staleTime: 30_000,
  });
}

export function useDeleteToolPolicyMutation() {
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await api.DELETE("/v1/policies/{id}", {
        params: { path: { id } },
      });
      if (error) throw new Error(errorMessage(error));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
    },
  });
}
