import { create } from 'zustand';
import type {
  ApprovalDecision,
  InteractionDto,
  RunInfoDto,
  ThinkingLevel,
  ThreadStatusDto,
  TimelineBlockDto,
  UserEventDto,
} from '@orch/api-client';
import { PureTimelineEngine, userEventThreadId } from '@orch/api-client/pure';
import { orchApi } from './apiClient';
import {
  stagePickedFile,
  toAttachmentInputs,
  type StagedAttachment,
} from './attachmentUploader';
import { useDictationStore } from './dictationStore';
import { useSessionStore } from './sessionStore';
import { useWorkspaceFilesStore } from './workspaceFilesStore';

const timelineEngine = new PureTimelineEngine();

let loadSeq = 0;
let loadingThreadId: string | null = null;
let pendingLoadEvents: UserEventDto[] = [];

export interface TimelineSnapshotState {
  threadId: string;
  blocks: TimelineBlockDto[];
  activeRun: RunInfoDto | null;
  pendingInteractions: InteractionDto[];
  taskStatus: ThreadStatusDto | null;
  promptTokens: number;
  cachedTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalReasoningTokens: number;
  totalCachedTokens: number;
  contextWindow: number;
}

function readEngineState(): TimelineSnapshotState {
  return {
    threadId: timelineEngine.threadId,
    blocks: [...timelineEngine.blocks],
    activeRun: timelineEngine.activeRun,
    pendingInteractions: [...timelineEngine.pendingInteractions],
    taskStatus: timelineEngine.taskStatus,
    promptTokens: timelineEngine.promptTokens,
    cachedTokens: timelineEngine.cachedTokens,
    totalInputTokens: timelineEngine.totalInputTokens,
    totalOutputTokens: timelineEngine.totalOutputTokens,
    totalReasoningTokens: timelineEngine.totalReasoningTokens,
    totalCachedTokens: timelineEngine.totalCachedTokens,
    contextWindow: timelineEngine.contextWindow,
  };
}

function resolveContextWindow(modelId: string | null | undefined): number {
  if (!modelId) return 0;
  const models = useSessionStore.getState().models;
  return models.find((m) => m.id === modelId)?.contextWindow ?? 0;
}

function nextConversationKey(): string {
  return `conv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export interface ChatState {
  conversationKey: string;
  activeThreadId: string | null;
  activeThreadLoading: boolean;
  activeThreadError: string | null;
  runError: string | null;
  draftWorkspaceUri: string | null;
  draftModelId: string | null;
  draftThinkingLevel: ThinkingLevel | null;
  timeline: TimelineSnapshotState;
  promptText: string;
  attachments: StagedAttachment[];
  sendingPrompt: boolean;
  respondingInteractionId: string | null;

  openThread(threadId: string, force?: boolean): Promise<void>;
  startNewChat(workspaceUri?: string | null): void;
  setDraftWorkspace(workspaceUri: string): Promise<void>;
  setThreadModelAndThinking(modelId: string, thinking: ThinkingLevel): Promise<void>;
  setPromptText(text: string): void;
  attachFile(file: {
    uri: string;
    name?: string | null;
    mime?: string | null;
    sizeBytes?: number | null;
  }): Promise<void>;
  removeAttachment(id: string): void;
  clearAttachments(): void;
  sendPrompt(): Promise<void>;
  cancelActiveRun(): Promise<void>;
  respondInteraction(
    interactionId: string,
    payload: { decision?: ApprovalDecision; answer?: string },
  ): Promise<void>;
  deleteThread(threadId: string): Promise<void>;
  renameThread(threadId: string, title: string): Promise<void>;
  applyStreamEvent(ev: UserEventDto): void;
  clearIfActiveThread(threadId: string): void;
  reset(): void;
}

export const useChatStore = create<ChatState>((set, get) => ({
  conversationKey: nextConversationKey(),
  activeThreadId: null,
  activeThreadLoading: false,
  activeThreadError: null,
  runError: null,
  draftWorkspaceUri: null,
  draftModelId: null,
  draftThinkingLevel: null,
  timeline: readEngineState(),
  promptText: '',
  attachments: [],
  sendingPrompt: false,
  respondingInteractionId: null,

  async openThread(threadId, force = false) {
    const cleanId = threadId.trim();
    if (!cleanId) return;
    const prev = get();
    const sameThread = prev.activeThreadId === cleanId;
    if (!force && sameThread && !prev.activeThreadLoading && !prev.activeThreadError) {
      return;
    }

    if (!sameThread) {
      void useDictationStore.getState().stop();
      timelineEngine.clear();
    }

    const requestSeq = ++loadSeq;
    const convKey = sameThread ? prev.conversationKey : nextConversationKey();
    loadingThreadId = cleanId;
    pendingLoadEvents = [];

    set({
      conversationKey: convKey,
      activeThreadId: cleanId,
      activeThreadLoading: true,
      activeThreadError: null,
      runError: null,
      ...(sameThread
        ? {}
        : {
            timeline: readEngineState(),
            attachments: [],
            promptText: '',
          }),
    });

    try {
      const snapshot = await orchApi.getThread(cleanId);
      if (loadSeq !== requestSeq || get().activeThreadId !== cleanId) {
        return;
      }

      timelineEngine.loadSnapshot(snapshot);
      timelineEngine.contextWindow = resolveContextWindow(snapshot.thread.modelId);

      const buffered = pendingLoadEvents;
      loadingThreadId = null;
      pendingLoadEvents = [];

      const initialRunError =
        snapshot.activeRun?.status === 'failed'
          ? snapshot.activeRun.errorMessage || 'Run failed'
          : null;

      useSessionStore.getState().upsertThread(snapshot.thread);
      set({
        activeThreadLoading: false,
        activeThreadError: null,
        runError: initialRunError,
        timeline: readEngineState(),
      });

      for (const ev of buffered) {
        get().applyStreamEvent(ev);
      }

      if (snapshot.thread.workspaceUri) {
        void useWorkspaceFilesStore
          .getState()
          .loadWorkspaceIndex(snapshot.thread.workspaceUri);
      }
    } catch (err) {
      if (loadSeq !== requestSeq || get().activeThreadId !== cleanId) {
        return;
      }
      loadingThreadId = null;
      pendingLoadEvents = [];
      set({
        activeThreadLoading: false,
        activeThreadError:
          err instanceof Error ? err.message : 'Failed to open thread',
      });
    }
  },

  startNewChat(workspaceUri) {
    loadSeq += 1;
    loadingThreadId = null;
    pendingLoadEvents = [];
    void useDictationStore.getState().stop();
    timelineEngine.clear();

    const session = useSessionStore.getState();
    const resolvedWs =
      workspaceUri ??
      session.activeWorkspaceUri ??
      session.workspaces[0]?.workspaceUri ??
      null;

    set({
      conversationKey: nextConversationKey(),
      activeThreadId: null,
      activeThreadLoading: false,
      activeThreadError: null,
      runError: null,
      draftWorkspaceUri: resolvedWs,
      draftModelId: session.defaultModelId,
      draftThinkingLevel: session.thinkingEffort,
      timeline: readEngineState(),
      attachments: [],
    });

    if (resolvedWs) {
      void useWorkspaceFilesStore.getState().loadWorkspaceIndex(resolvedWs);
    }
  },

  async setDraftWorkspace(workspaceUri) {
    set({ draftWorkspaceUri: workspaceUri });
    await useSessionStore.getState().setActiveWorkspaceUri(workspaceUri);
    void useWorkspaceFilesStore.getState().loadWorkspaceIndex(workspaceUri);
  },

  async setThreadModelAndThinking(modelId, thinking) {
    const threadId = get().activeThreadId;
    const session = useSessionStore.getState();
    await session.setDefaultPreferences(modelId, thinking);

    if (!threadId) {
      set({ draftModelId: modelId, draftThinkingLevel: thinking });
      return;
    }

    try {
      const updated = await orchApi.updateThread(threadId, {
        modelId,
        thinkingLevel: thinking,
      });
      if (get().activeThreadId === threadId) {
        timelineEngine.contextWindow = resolveContextWindow(updated.modelId);
        set({ timeline: readEngineState() });
      }
      session.upsertThread(updated);
    } catch (err) {
      session.showSnackbar(
        err instanceof Error ? err.message : 'Failed to update model',
      );
    }
  },

  setPromptText(text) {
    set({ promptText: text });
  },

  async attachFile(file) {
    const state = get();
    const session = useSessionStore.getState();
    const thread = state.activeThreadId
      ? session.threads.find((t) => t.id === state.activeThreadId)
      : null;
    const modelId =
      thread?.modelId ?? state.draftModelId ?? session.defaultModelId;
    const model = session.models.find((m) => m.id === modelId);

    const staged = await stagePickedFile({
      uri: file.uri,
      name: file.name,
      mime: file.mime,
      sizeBytes: file.sizeBytes,
      existing: state.attachments,
      limits: session.limits,
      modalities: model?.modalities,
    });
    set((s) => ({ attachments: [...s.attachments, staged] }));
  },

  removeAttachment(id) {
    set((s) => ({
      attachments: s.attachments.filter((a) => a.id !== id),
    }));
  },

  clearAttachments() {
    set({ attachments: [] });
  },

  async sendPrompt() {
    const state = get();
    const text = state.promptText.trim();
    const pendingAttachments = state.attachments;
    if ((!text && pendingAttachments.length === 0) || state.sendingPrompt) {
      return;
    }

    const startConvKey = state.conversationKey;
    const expectedThreadId = state.activeThreadId;
    const attachmentInputs = toAttachmentInputs(pendingAttachments);

    if (useDictationStore.getState().dictating) {
      void useDictationStore.getState().stop();
    }

    set({
      sendingPrompt: true,
      promptText: '',
      attachments: [],
      activeThreadError: null,
      runError: null,
    });

    try {
      const session = useSessionStore.getState();
      let threadId = expectedThreadId;
      const modelId = state.draftModelId ?? session.defaultModelId;
      const thinkingLevel = state.draftThinkingLevel ?? session.thinkingEffort;

      if (!threadId) {
        const wsUri =
          state.draftWorkspaceUri ??
          session.activeWorkspaceUri ??
          session.workspaces[0]?.workspaceUri ??
          null;
        const created = await orchApi.createThread({
          workspaceUri: wsUri,
          modelId,
          thinkingLevel,
        });
        session.upsertThread(created);

        if (get().conversationKey !== startConvKey) {
          set({ sendingPrompt: false });
          return;
        }
        threadId = created.id;
        timelineEngine.threadId = threadId;
        timelineEngine.contextWindow = resolveContextWindow(created.modelId);
        set({ activeThreadId: threadId });
      }

      const activeRun = timelineEngine.activeRun;
      const running =
        activeRun != null &&
        (activeRun.status === 'running' ||
          activeRun.status === 'waiting_interaction');

      if (running) {
        await orchApi.steerThread(threadId, {
          text: text || 'See attached files.',
          attachments: attachmentInputs.length > 0 ? attachmentInputs : undefined,
        });
        session.showSnackbar('Steering message queued');
      } else {
        const activeThread = useSessionStore
          .getState()
          .threads.find((t) => t.id === threadId);
        const started = await orchApi.startRun(threadId, {
          text,
          modelId: activeThread?.modelId ?? modelId,
          thinkingLevel: activeThread?.thinkingLevel ?? thinkingLevel,
          attachments: attachmentInputs.length > 0 ? attachmentInputs : undefined,
        });

        if (get().conversationKey === startConvKey) {
          timelineEngine.appendOptimisticRun(started.run, started.userBlock);
          set({ timeline: readEngineState() });
        }
      }

      if (get().conversationKey === startConvKey) {
        set({ sendingPrompt: false });
      }
    } catch (err) {
      if (get().conversationKey === startConvKey) {
        set((s) => ({
          sendingPrompt: false,
          promptText: s.promptText || text,
          attachments:
            s.attachments.length > 0 ? s.attachments : pendingAttachments,
          activeThreadError:
            err instanceof Error ? err.message : 'Failed to send prompt',
        }));
      }
    }
  },

  async cancelActiveRun() {
    const run = timelineEngine.activeRun;
    if (!run) return;
    try {
      await orchApi.cancelRun(run.id);
    } catch (err) {
      useSessionStore
        .getState()
        .showSnackbar(
          err instanceof Error ? err.message : 'Failed to cancel run',
        );
    }
  },

  async respondInteraction(interactionId, payload) {
    set({ respondingInteractionId: interactionId });
    try {
      await orchApi.respondInteraction(interactionId, payload);
      set({ respondingInteractionId: null });
    } catch (err) {
      set({ respondingInteractionId: null });
      useSessionStore
        .getState()
        .showSnackbar(
          err instanceof Error ? err.message : 'Failed to respond',
        );
      throw err;
    }
  },

  async deleteThread(threadId) {
    try {
      await orchApi.deleteThread(threadId);
      useSessionStore.getState().removeThread(threadId);
      get().clearIfActiveThread(threadId);
    } catch (err) {
      useSessionStore
        .getState()
        .showSnackbar(
          err instanceof Error ? err.message : 'Failed to delete run',
        );
    }
  },

  async renameThread(threadId, title) {
    const trimmed = title.trim();
    if (!trimmed) return;
    try {
      const updated = await orchApi.updateThread(threadId, { title: trimmed });
      useSessionStore.getState().upsertThread(updated);
    } catch (err) {
      useSessionStore
        .getState()
        .showSnackbar(
          err instanceof Error ? err.message : 'Failed to rename run',
        );
    }
  },

  applyStreamEvent(ev) {
    const targetThreadId = userEventThreadId(ev);
    if (!targetThreadId) return;

    if (loadingThreadId && targetThreadId === loadingThreadId) {
      pendingLoadEvents.push(ev);
      return;
    }

    if (targetThreadId !== timelineEngine.threadId) {
      return;
    }

    const applied = timelineEngine.applyEvent(ev);
    if (!applied) return;

    const snapshot = readEngineState();
    let nextRunError = get().runError;
    if (ev.type === 'run_started') {
      nextRunError = null;
    } else if (ev.type === 'run_finished' && ev.run.status === 'failed') {
      nextRunError = ev.run.errorMessage || 'Run failed';
    }

    set({ timeline: snapshot, runError: nextRunError });

    useSessionStore.getState().patchThread(targetThreadId, (t) => ({
      ...t,
      activeRunId: snapshot.activeRun?.id ?? null,
      activeRunStatus: snapshot.activeRun?.status ?? null,
      taskStatus: snapshot.taskStatus ?? t.taskStatus,
      lastPromptTokens: snapshot.promptTokens || t.lastPromptTokens,
      lastCachedTokens: snapshot.cachedTokens ?? t.lastCachedTokens,
      updatedAt:
        ev.type === 'run_started' || ev.type === 'run_finished'
          ? new Date().toISOString()
          : t.updatedAt,
    }));
  },

  clearIfActiveThread(threadId) {
    if (get().activeThreadId !== threadId) return;
    loadSeq += 1;
    loadingThreadId = null;
    pendingLoadEvents = [];
    timelineEngine.clear();
    set({
      conversationKey: nextConversationKey(),
      activeThreadId: null,
      activeThreadLoading: false,
      activeThreadError: null,
      runError: null,
      timeline: readEngineState(),
    });
  },

  reset() {
    loadSeq += 1;
    loadingThreadId = null;
    pendingLoadEvents = [];
    timelineEngine.clear();
    set({
      conversationKey: nextConversationKey(),
      activeThreadId: null,
      activeThreadLoading: false,
      activeThreadError: null,
      runError: null,
      draftWorkspaceUri: null,
      draftModelId: null,
      draftThinkingLevel: null,
      timeline: readEngineState(),
      promptText: '',
      attachments: [],
      sendingPrompt: false,
      respondingInteractionId: null,
    });
  },
}));
