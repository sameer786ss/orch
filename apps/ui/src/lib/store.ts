import { getClientConstants } from "@orch/api-client/core";
import {
  OrchHttpError,
  type ApprovalDecision,
  type AttachmentInputDto,
  type BootstrapResponseDto,
  type InteractionDto,
  type ModelOptionDto,
  type RunInfoDto,
  type ThinkingLevel,
  type ThreadStatusDto,
  type ThreadSummaryDto,
  type TimelineBlockDto,
  type ToolPolicyDto,
  type UserEventDto,
} from "@orch/api-client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { immer } from "zustand/middleware/immer";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { queryClient, queryKeys } from "./queryClient";
import * as Sentry from "@sentry/react";
import { runtime } from "./runtime";
import { apiForWorkspace, cloudApi, errorMessage } from "./transport";
import { getActiveWorkspace, useBootstrapQuery, useWorkspaceSelection } from "./workspaces";

function workspaceUriForThread(
  threadId: string,
  activeThread?: ThreadSummaryDto | null,
): string | undefined {
  if (activeThread?.id === threadId) return activeThread.workspaceUri;
  const cached = queryClient.getQueryData<ThreadSummaryDto[]>(queryKeys.threads);
  return cached?.find((t) => t.id === threadId)?.workspaceUri;
}

function clientForThread(threadId: string, activeThread?: ThreadSummaryDto | null) {
  return apiForWorkspace(workspaceUriForThread(threadId, activeThread));
}

export function isRunActive(run: RunInfoDto | null | undefined): boolean {
  return run?.status === "running" || run?.status === "waiting_interaction";
}

export function selectIsHome(s: {
  blocks: TimelineBlockDto[];
  pendingInteractions: InteractionDto[];
  loadingThread: boolean;
  currentThreadId: string | null;
}): boolean {
  return (
    s.blocks.length === 0 &&
    s.pendingInteractions.length === 0 &&
    !s.loadingThread &&
    s.currentThreadId === null
  );
}

export type ThreadTone = "needs" | "run" | null;

export function threadTone(thread: ThreadSummaryDto): ThreadTone {
  if (thread.activeRunStatus === "waiting_interaction") return "needs";
  return thread.activeRunStatus === "running" ? "run" : null;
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
  taskStatus: ThreadStatusDto | null;
  blocks: TimelineBlockDto[];
  pendingInteractions: InteractionDto[];
  appliedSeq: number;
  promptTokens: number;
  cachedTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalReasoningTokens: number;
  totalCachedTokens: number;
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
  taskStatus: null,
  blocks: [],
  pendingInteractions: [],
  appliedSeq: 0,
  promptTokens: 0,
  cachedTokens: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalReasoningTokens: 0,
  totalCachedTokens: 0,
  contextWindow: 0,
  selectedModelId: null,
  thinkingLevel: getClientConstants().defaultThinkingLevel as ThinkingLevel,
  loadingThread: false,
  sending: false,
  compacting: false,
  error: null,
};

let modelPatchSeq = 0;
let thinkingPatchSeq = 0;
let pendingModelPatches = 0;
let pendingThinkingPatches = 0;
let chatEpoch = 0;
let selectThreadAbort: AbortController | null = null;

function resolveModelContextWindow(modelId: string | null | undefined): number {
  const bootstrap = queryClient.getQueryData<BootstrapResponseDto>(queryKeys.bootstrap);
  const models = bootstrap?.models ?? [];
  return models.find((m) => m.id === modelId)?.contextWindow ?? 0;
}

export const useChatStore = create(
  immer<ChatState & ChatActions>((set, get) => ({
    ...INITIAL_STATE,

    newChat: () => {
      chatEpoch += 1;
      selectThreadAbort?.abort();
      selectThreadAbort = null;
      useArtifactsStore.getState().dropWorkspaceTabs();
      set((s) => {
        s.currentThreadId = null;
        s.thread = null;
        s.activeRun = null;
        s.taskStatus = null;
        s.blocks = [];
        s.pendingInteractions = [];
        s.appliedSeq = 0;
        s.promptTokens = 0;
        s.cachedTokens = 0;
        s.totalInputTokens = 0;
        s.totalOutputTokens = 0;
        s.totalReasoningTokens = 0;
        s.totalCachedTokens = 0;
        s.contextWindow = 0;
        s.loadingThread = false;
        s.sending = false;
        s.compacting = false;
        s.error = null;
      });
    },

    selectThread: async (threadId: string) => {
      const cleanId = threadId.trim();
      if (!cleanId) return;
      const myEpoch = ++chatEpoch;
      selectThreadAbort?.abort();
      const ac = new AbortController();
      selectThreadAbort = ac;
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
        const knownUri = workspaceUriForThread(cleanId, get().thread);
        let res = await (knownUri ? apiForWorkspace(knownUri) : clientForThread(cleanId, get().thread)).GET(
          "/v1/threads/{id}",
          {
            params: { path: { id: cleanId } },
            signal: ac.signal,
          },
        );
        if (!knownUri && runtime.localApi && res.response.status === 404) {
          res = await cloudApi.GET("/v1/threads/{id}", {
            params: { path: { id: cleanId } },
            signal: ac.signal,
          });
        }
        const { data, error } = res;
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to load thread"));
        }
        if (myEpoch !== chatEpoch || get().currentThreadId !== cleanId) return;

        upsertThreadInCache(data.thread);
        useWorkspaceSelection.getState().setSelectedWorkspace({
          workspaceUri: data.thread.workspaceUri,
          label: data.thread.workspaceLabel,
        });

        set((s) => {
          s.thread = data.thread;
          s.activeRun = data.activeRun ?? null;
          s.taskStatus = data.thread.taskStatus ?? null;
          s.blocks = data.blocks;
          s.pendingInteractions = data.pendingInteractions;
          s.appliedSeq = data.snapshotSeq;
          s.promptTokens = data.thread.lastPromptTokens;
          s.cachedTokens = data.thread.lastCachedTokens ?? 0;
          s.totalInputTokens = data.thread.totalInputTokens ?? 0;
          s.totalOutputTokens = data.thread.totalOutputTokens ?? 0;
          s.totalReasoningTokens = data.thread.totalReasoningTokens ?? 0;
          s.totalCachedTokens = data.thread.totalCachedTokens ?? 0;
          s.contextWindow = resolveModelContextWindow(data.thread.modelId);
          s.selectedModelId = data.thread.modelId;
          s.thinkingLevel = data.thread.thinkingLevel;
          s.compacting = data.blocks.some(
            (b) => b.kind === "compaction" && b.status === "running",
          );
          s.loadingThread = false;
          s.error =
            data.activeRun?.status === "failed"
              ? (data.activeRun.errorMessage ?? "Run failed")
              : null;
        });
      } catch (e) {
        if (ac.signal.aborted || myEpoch !== chatEpoch || get().currentThreadId !== cleanId) return;
        const msg = errorMessage(e);
        Sentry.captureException(e, { tags: { area: "chat", action: "select_thread" } });
        set((s) => {
          s.loadingThread = false;
          s.error = msg;
        });
      } finally {
        if (selectThreadAbort === ac) {
          selectThreadAbort = null;
        }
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
      const startEpoch = chatEpoch;
      set((s) => {
        s.sending = true;
        s.error = null;
      });

      let activeThreadId = targetThreadBefore;
      try {
        const { selectedModelId, thinkingLevel, activeRun } = get();

        if (!activeThreadId) {
          const ws = getActiveWorkspace();
          const { data: created, error } = await apiForWorkspace(ws?.workspaceUri).POST("/v1/threads", {
            body: {
              workspaceUri: ws?.workspaceUri,
              modelId: selectedModelId ?? undefined,
              thinkingLevel,
            },
          });
          if (error || !created) {
            throw new Error(errorMessage(error ?? "Failed to create thread"));
          }
          activeThreadId = created.id;
          upsertThreadInCache(created);
          if (chatEpoch !== startEpoch) {
            set((s) => {
              s.sending = false;
            });
            return;
          }
          set((s) => {
            if (chatEpoch === startEpoch && s.currentThreadId === targetThreadBefore) {
              s.currentThreadId = created.id;
              s.thread = created;
              s.contextWindow = resolveModelContextWindow(created.modelId);
            }
          });
        }

        const threadClient = clientForThread(activeThreadId, get().thread);

        if (isRunActive(activeRun)) {
          Sentry.addBreadcrumb({ category: "chat", message: "steer active run", data: { threadId: activeThreadId } });
          const { error, response } = await threadClient.POST("/v1/threads/{id}/steer", {
            params: { path: { id: activeThreadId } },
            body: { text: trimmed, attachments },
          });
          if (error) {
            if (response.status === 404) {
              set((s) => {
                if (s.currentThreadId === activeThreadId) {
                  s.activeRun = null;
                }
              });
            }
            throw new OrchHttpError(response.status, `HTTP_${response.status}`, errorMessage(error));
          }
          set((s) => {
            s.sending = false;
          });
          return;
        }

        const seqBeforeRun = get().appliedSeq;
        Sentry.addBreadcrumb({ category: "chat", message: "start run", data: { threadId: activeThreadId } });
        const { data, error } = await threadClient.POST("/v1/threads/{id}/runs", {
          params: { path: { id: activeThreadId } },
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
          if (s.currentThreadId === activeThreadId) {
            if (s.appliedSeq === seqBeforeRun || !s.activeRun) {
              s.activeRun = data.run;
            }
            upsertBlock(s.blocks, data.userBlock);
          }
          s.sending = false;
        });
      } catch (e) {
        const msg = errorMessage(e);
        Sentry.captureException(e, { tags: { area: "chat", action: "send" } });
        set((s) => {
          s.sending = false;
          if (
            chatEpoch === startEpoch &&
            (s.currentThreadId === activeThreadId || s.currentThreadId === targetThreadBefore)
          ) {
            s.error = msg;
          }
        });
        throw e;
      }
    },

    cancel: async () => {
      const runId = get().activeRun?.id;
      if (!runId) return;
      const client = apiForWorkspace(get().thread?.workspaceUri);
      try {
        Sentry.addBreadcrumb({ category: "chat", message: "cancel run", data: { runId } });
        const { error } = await client.POST("/v1/runs/{id}/cancel", {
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
      const { error } = await clientForThread(threadId, get().thread).DELETE("/v1/threads/{id}", {
        params: { path: { id: threadId } },
      });
      if (error) throw new Error(errorMessage(error));
      removeThreadFromCache(threadId);
      if (get().currentThreadId === threadId) {
        get().newChat();
      }
    },

    respondInteraction: async (interactionId, body) => {
      const client = apiForWorkspace(get().thread?.workspaceUri);
      try {
        const { error } = await client.POST("/v1/interactions/{id}/respond", {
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
          void queryClient.invalidateQueries({ queryKey: queryKeys.policies() });
        }
      } catch (e) {
        set((s) => {
          s.error = errorMessage(e);
        });
      }
    },

    setModel: (modelId: string) => {
      const prevModelId = get().selectedModelId;
      set((s) => {
        s.selectedModelId = modelId;
      });
      const threadId = get().currentThreadId;
      if (!threadId) return;
      const seq = ++modelPatchSeq;
      pendingModelPatches += 1;
      void clientForThread(threadId, get().thread)
        .PATCH("/v1/threads/{id}", {
          params: { path: { id: threadId } },
          body: { modelId },
        })
        .then(({ data, error }) => {
          if (seq !== modelPatchSeq || get().currentThreadId !== threadId) return;
          if (error) {
            set((s) => {
              s.selectedModelId = prevModelId;
              s.error = errorMessage(error);
            });
            return;
          }
          if (data) upsertThreadInCache(data);
        })
        .catch((err) => {
          if (seq !== modelPatchSeq || get().currentThreadId !== threadId) return;
          set((s) => {
            s.selectedModelId = prevModelId;
            s.error = errorMessage(err);
          });
        })
        .finally(() => {
          pendingModelPatches = Math.max(0, pendingModelPatches - 1);
        });
    },

    setThinkingLevel: (level: ThinkingLevel) => {
      const prevLevel = get().thinkingLevel;
      set((s) => {
        s.thinkingLevel = level;
      });
      const threadId = get().currentThreadId;
      if (!threadId) return;
      const seq = ++thinkingPatchSeq;
      pendingThinkingPatches += 1;
      void clientForThread(threadId, get().thread)
        .PATCH("/v1/threads/{id}", {
          params: { path: { id: threadId } },
          body: { thinkingLevel: level },
        })
        .then(({ data, error }) => {
          if (seq !== thinkingPatchSeq || get().currentThreadId !== threadId) return;
          if (error) {
            set((s) => {
              s.thinkingLevel = prevLevel;
              s.error = errorMessage(error);
            });
            return;
          }
          if (data) upsertThreadInCache(data);
        })
        .catch((err) => {
          if (seq !== thinkingPatchSeq || get().currentThreadId !== threadId) return;
          set((s) => {
            s.thinkingLevel = prevLevel;
            s.error = errorMessage(err);
          });
        })
        .finally(() => {
          pendingThinkingPatches = Math.max(0, pendingThinkingPatches - 1);
        });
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
            s.cachedTokens = ev.thread.lastCachedTokens ?? 0;
            s.totalInputTokens = ev.thread.totalInputTokens ?? 0;
            s.totalOutputTokens = ev.thread.totalOutputTokens ?? 0;
            s.totalReasoningTokens = ev.thread.totalReasoningTokens ?? 0;
            s.totalCachedTokens = ev.thread.totalCachedTokens ?? 0;
            if (pendingModelPatches === 0) {
              s.selectedModelId = ev.thread.modelId;
              s.contextWindow = resolveModelContextWindow(ev.thread.modelId);
            }
            if (pendingThinkingPatches === 0) {
              s.thinkingLevel = ev.thread.thinkingLevel;
            }
            s.taskStatus = ev.thread.taskStatus ?? null;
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
            s.pendingInteractions = [];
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
            s.cachedTokens = ev.cachedTokens ?? 0;
            s.totalInputTokens = ev.totalInputTokens ?? 0;
            s.totalOutputTokens = ev.totalOutputTokens ?? 0;
            s.totalReasoningTokens = ev.totalReasoningTokens ?? 0;
            s.totalCachedTokens = ev.totalCachedTokens ?? 0;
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
              s.cachedTokens = 0;
              s.contextWindow = ev.block.contextWindow;
            }
            break;
          }
          case "status_updated": {
            s.taskStatus = ev.status ?? null;
            break;
          }
        }
      });
    },

    reset: () => {
      chatEpoch += 1;
      selectThreadAbort?.abort();
      selectThreadAbort = null;
      pendingModelPatches = 0;
      pendingThinkingPatches = 0;
      set(() => ({ ...INITIAL_STATE }));
    },
  })),
);

registerAuthResetHandler(() => useChatStore.getState().reset());

export function useSelectedModel(): {
  models: ModelOptionDto[];
  selectedModel: ModelOptionDto | null;
} {
  const { data: bootstrap } = useBootstrapQuery();
  const models = bootstrap?.models ?? [];
  const selectedId = useChatStore((s) => s.selectedModelId);
  const selectedModel = models.find((m) => m.id === selectedId) ?? models[0] ?? null;
  return { models, selectedModel };
}

export function useToolPoliciesQuery(enabled = true) {
  const authStatus = useAuthStore((s) => s.status);
  return useQuery<ToolPolicyDto[]>({
    queryKey: queryKeys.policies(),
    queryFn: async () => {
      if (!runtime.localApi) {
        const { data, error } = await cloudApi.GET("/v1/policies");
        if (error || !data) {
          throw new Error(errorMessage(error ?? "Failed to load command policies"));
        }
        return data;
      }
      const [localRes, cloudRes] = await Promise.allSettled([
        runtime.localApi.GET("/v1/policies"),
        cloudApi.GET("/v1/policies"),
      ]);
      const localList =
        localRes.status === "fulfilled" && !localRes.value.error ? localRes.value.data : [];
      const cloudList =
        cloudRes.status === "fulfilled" && !cloudRes.value.error ? cloudRes.value.data : [];
      return [...(localList ?? []), ...(cloudList ?? [])].sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
      );
    },
    enabled: authStatus === "signedIn" && enabled,
    staleTime: 30_000,
  });
}

export function useDeleteToolPolicyMutation() {
  return useMutation({
    mutationFn: async (policy: { id: string; workspaceUri: string }) => {
      const { error } = await apiForWorkspace(policy.workspaceUri).DELETE("/v1/policies/{id}", {
        params: { path: { id: policy.id } },
      });
      if (error) throw new Error(errorMessage(error));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.policies() });
    },
  });
}
