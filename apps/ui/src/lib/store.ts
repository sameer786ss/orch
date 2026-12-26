import {
  PureTimelineEngine,
  getClientConstants,
  isRunActive,
  upsertThreadInList,
} from "@orch/api-client/pure";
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
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { registerAuthResetHandler } from "./authReset";
import { queryClient, queryKeys } from "./queryClient";
import * as Sentry from "@sentry/react";
import { api, errorMessage } from "./transport";
import { getActiveWorkspace, useBootstrapQuery, useWorkspaceSelection } from "./workspaces";

export { isRunActive };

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
  queryClient.setQueryData<ThreadSummaryDto[]>(queryKeys.threads, (prev) =>
    upsertThreadInList(prev ?? [], thread),
  );
}

function removeThreadFromCache(threadId: string): void {
  queryClient.setQueryData<ThreadSummaryDto[]>(queryKeys.threads, (prev) =>
    (prev ?? []).filter((t) => t.id !== threadId),
  );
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

const timeline = new PureTimelineEngine();

function timelineSlice() {
  return {
    activeRun: timeline.activeRun,
    taskStatus: timeline.taskStatus,
    blocks: timeline.blocks,
    pendingInteractions: timeline.pendingInteractions,
    appliedSeq: timeline.appliedSeq,
    promptTokens: timeline.promptTokens,
    cachedTokens: timeline.cachedTokens,
    totalInputTokens: timeline.totalInputTokens,
    totalOutputTokens: timeline.totalOutputTokens,
    totalReasoningTokens: timeline.totalReasoningTokens,
    totalCachedTokens: timeline.totalCachedTokens,
    contextWindow: timeline.contextWindow,
    compacting: timeline.compacting,
  };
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

export const useChatStore = create<ChatState & ChatActions>((set, get) => ({
  ...INITIAL_STATE,

  newChat: () => {
    chatEpoch += 1;
    selectThreadAbort?.abort();
    selectThreadAbort = null;
    timeline.clear();
    useArtifactsStore.getState().dropWorkspaceTabs();
    set({
      currentThreadId: null,
      thread: null,
      ...timelineSlice(),
      loadingThread: false,
      sending: false,
      error: null,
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
    set({
      currentThreadId: cleanId,
      loadingThread: true,
      error: null,
    });

    try {
      const { data, error } = await api.GET("/v1/threads/{id}", {
        params: { path: { id: cleanId } },
        signal: ac.signal,
      });
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load thread"));
      }
      if (myEpoch !== chatEpoch || get().currentThreadId !== cleanId) return;

      upsertThreadInCache(data.thread);
      useWorkspaceSelection.getState().setSelectedWorkspace({
        workspaceUri: data.thread.workspaceUri,
        label: data.thread.workspaceLabel,
      });

      timeline.loadSnapshot(data);
      timeline.contextWindow = resolveModelContextWindow(data.thread.modelId);

      set({
        thread: data.thread,
        ...timelineSlice(),
        selectedModelId: data.thread.modelId,
        thinkingLevel: data.thread.thinkingLevel,
        loadingThread: false,
        error:
          data.activeRun?.status === "failed"
            ? (data.activeRun.errorMessage ?? "Run failed")
            : null,
      });
    } catch (e) {
      if (ac.signal.aborted || myEpoch !== chatEpoch || get().currentThreadId !== cleanId) return;
      const msg = errorMessage(e);
      Sentry.captureException(e, { tags: { area: "chat", action: "select_thread" } });
      set({
        loadingThread: false,
        error: msg,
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
    set({ sending: true, error: null });

    let activeThreadId = targetThreadBefore;
    try {
      const { selectedModelId, thinkingLevel, activeRun } = get();

      if (!activeThreadId) {
        const ws = getActiveWorkspace();
        const { data: created, error } = await api.POST("/v1/threads", {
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
          set({ sending: false });
          return;
        }
        if (get().currentThreadId === targetThreadBefore) {
          timeline.threadId = created.id;
          timeline.contextWindow = resolveModelContextWindow(created.modelId);
          set({
            currentThreadId: created.id,
            thread: created,
            contextWindow: timeline.contextWindow,
          });
        }
      }

      if (isRunActive(activeRun)) {
        Sentry.addBreadcrumb({ category: "chat", message: "steer active run", data: { threadId: activeThreadId } });
        const { error, response } = await api.POST("/v1/threads/{id}/steer", {
          params: { path: { id: activeThreadId } },
          body: { text: trimmed, attachments },
        });
        if (error) {
          if (response.status === 404 && get().currentThreadId === activeThreadId) {
            timeline.activeRun = null;
            set({ activeRun: null });
          }
          throw new OrchHttpError(response.status, `HTTP_${response.status}`, errorMessage(error));
        }
        set({ sending: false });
        return;
      }

      const seqBeforeRun = timeline.appliedSeq;
      Sentry.addBreadcrumb({ category: "chat", message: "start run", data: { threadId: activeThreadId } });
      const { data, error } = await api.POST("/v1/threads/{id}/runs", {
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

      if (get().currentThreadId === activeThreadId) {
        const keepRun = timeline.appliedSeq === seqBeforeRun || !timeline.activeRun;
        const prevActiveRun = timeline.activeRun;
        timeline.appendOptimisticRun(keepRun ? data.run : prevActiveRun!, data.userBlock);
        set({
          blocks: timeline.blocks,
          activeRun: timeline.activeRun,
          sending: false,
        });
      } else {
        set({ sending: false });
      }
    } catch (e) {
      const msg = errorMessage(e);
      Sentry.captureException(e, { tags: { area: "chat", action: "send" } });
      const canSetErr =
        chatEpoch === startEpoch &&
        (get().currentThreadId === activeThreadId || get().currentThreadId === targetThreadBefore);
      set(canSetErr ? { sending: false, error: msg } : { sending: false });
      throw e;
    }
  },

  cancel: async () => {
    const runId = get().activeRun?.id;
    if (!runId) return;
    try {
      Sentry.addBreadcrumb({ category: "chat", message: "cancel run", data: { runId } });
      const { error } = await api.POST("/v1/runs/{id}/cancel", {
        params: { path: { id: runId } },
      });
      if (error) throw new Error(errorMessage(error));
    } catch (e) {
      set({ error: errorMessage(e) });
    }
  },

  deleteThread: async (threadId: string) => {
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
    try {
      const { error } = await api.POST("/v1/interactions/{id}/respond", {
        params: { path: { id: interactionId } },
        body,
      });
      if (error) throw new Error(errorMessage(error));
      timeline.resolveInteractionLocal(interactionId);
      set({
        pendingInteractions: timeline.pendingInteractions,
        activeRun: timeline.activeRun,
      });
      if (body.decision === "always_allow_command" || body.decision === "always_allow_workspace") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
      }
    } catch (e) {
      set({ error: errorMessage(e) });
    }
  },

  setModel: (modelId: string) => {
    const prevModelId = get().selectedModelId;
    set({ selectedModelId: modelId });
    const threadId = get().currentThreadId;
    if (!threadId) return;
    const seq = ++modelPatchSeq;
    pendingModelPatches += 1;
    void api
      .PATCH("/v1/threads/{id}", {
        params: { path: { id: threadId } },
        body: { modelId },
      })
      .then(({ data, error }) => {
        if (seq !== modelPatchSeq || get().currentThreadId !== threadId) return;
        if (error) {
          set({ selectedModelId: prevModelId, error: errorMessage(error) });
          return;
        }
        if (data) upsertThreadInCache(data);
      })
      .catch((err) => {
        if (seq !== modelPatchSeq || get().currentThreadId !== threadId) return;
        set({ selectedModelId: prevModelId, error: errorMessage(err) });
      })
      .finally(() => {
        pendingModelPatches = Math.max(0, pendingModelPatches - 1);
      });
  },

  setThinkingLevel: (level: ThinkingLevel) => {
    const prevLevel = get().thinkingLevel;
    set({ thinkingLevel: level });
    const threadId = get().currentThreadId;
    if (!threadId) return;
    const seq = ++thinkingPatchSeq;
    pendingThinkingPatches += 1;
    void api
      .PATCH("/v1/threads/{id}", {
        params: { path: { id: threadId } },
        body: { thinkingLevel: level },
      })
      .then(({ data, error }) => {
        if (seq !== thinkingPatchSeq || get().currentThreadId !== threadId) return;
        if (error) {
          set({ thinkingLevel: prevLevel, error: errorMessage(error) });
          return;
        }
        if (data) upsertThreadInCache(data);
      })
      .catch((err) => {
        if (seq !== thinkingPatchSeq || get().currentThreadId !== threadId) return;
        set({ thinkingLevel: prevLevel, error: errorMessage(err) });
      })
      .finally(() => {
        pendingThinkingPatches = Math.max(0, pendingThinkingPatches - 1);
      });
  },

  clearError: () => {
    set({ error: null });
  },

  applyStreamEvent: (ev: UserEventDto) => {
    if (ev.type === "thread_created" || ev.type === "thread_updated") {
      upsertThreadInCache(ev.thread);
      if (get().currentThreadId === ev.thread.id) {
        const nextModelId = pendingModelPatches === 0 ? ev.thread.modelId : get().selectedModelId;
        const nextContextWindow =
          pendingModelPatches === 0
            ? resolveModelContextWindow(ev.thread.modelId)
            : timeline.contextWindow;
        timeline.contextWindow = nextContextWindow;
        timeline.promptTokens = ev.thread.lastPromptTokens;
        timeline.cachedTokens = ev.thread.lastCachedTokens ?? 0;
        timeline.totalInputTokens = ev.thread.totalInputTokens ?? 0;
        timeline.totalOutputTokens = ev.thread.totalOutputTokens ?? 0;
        timeline.totalReasoningTokens = ev.thread.totalReasoningTokens ?? 0;
        timeline.totalCachedTokens = ev.thread.totalCachedTokens ?? 0;
        timeline.taskStatus = ev.thread.taskStatus ?? null;
        set({
          thread: ev.thread,
          promptTokens: timeline.promptTokens,
          cachedTokens: timeline.cachedTokens,
          totalInputTokens: timeline.totalInputTokens,
          totalOutputTokens: timeline.totalOutputTokens,
          totalReasoningTokens: timeline.totalReasoningTokens,
          totalCachedTokens: timeline.totalCachedTokens,
          contextWindow: nextContextWindow,
          selectedModelId: nextModelId,
          thinkingLevel:
            pendingThinkingPatches === 0 ? ev.thread.thinkingLevel : get().thinkingLevel,
          taskStatus: timeline.taskStatus,
        });
      }
      return;
    }

    if (ev.type === "thread_deleted") {
      removeThreadFromCache(ev.threadId);
      if (get().currentThreadId === ev.threadId) {
        get().newChat();
      }
      return;
    }

    if (!("threadId" in ev) || get().currentThreadId !== ev.threadId) return;
    if (!timeline.applyEvent(ev)) return;

    let nextError = get().error;
    if (ev.type === "run_started") {
      nextError = null;
    } else if (ev.type === "run_finished" && ev.run.status === "failed") {
      nextError = ev.run.errorMessage ?? "Run failed";
    }

    set({
      ...timelineSlice(),
      error: nextError,
    });
  },

  reset: () => {
    chatEpoch += 1;
    selectThreadAbort?.abort();
    selectThreadAbort = null;
    pendingModelPatches = 0;
    pendingThinkingPatches = 0;
    timeline.clear();
    set({ ...INITIAL_STATE });
  },
}));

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
    queryKey: queryKeys.policies,
    queryFn: async () => {
      const { data, error } = await api.GET("/v1/policies");
      if (error || !data) {
        throw new Error(errorMessage(error ?? "Failed to load command policies"));
      }
      return data;
    },
    enabled: authStatus === "signedIn" && enabled,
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
