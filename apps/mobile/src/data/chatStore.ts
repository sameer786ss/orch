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
import type { PendingSendMessage } from './chatRows';
import { useDictationStore } from './dictationStore';
import { useSessionStore } from './sessionStore';
import { useWorkspaceFilesStore } from './workspaceFilesStore';

const MAX_CACHED_ENGINES = 20;
const NEW_DRAFT_KEY = '__new__';

const engineCache = new Map<string, PureTimelineEngine>();
const loadingThreads = new Set<string>();
const pendingLoadEventsByThread = new Map<string, UserEventDto[]>();
const threadLoadSeq = new Map<string, number>();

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

interface DraftContent {
  text: string;
  attachments: StagedAttachment[];
}

const EMPTY_TIMELINE: TimelineSnapshotState = {
  threadId: '',
  blocks: [],
  activeRun: null,
  pendingInteractions: [],
  taskStatus: null,
  promptTokens: 0,
  cachedTokens: 0,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalReasoningTokens: 0,
  totalCachedTokens: 0,
  contextWindow: 0,
};

function getOrCreateEngine(threadId: string): PureTimelineEngine {
  let engine = engineCache.get(threadId);
  if (engine) {
    engineCache.delete(threadId);
    engineCache.set(threadId, engine);
    return engine;
  }
  engine = new PureTimelineEngine();
  engine.threadId = threadId;
  engineCache.set(threadId, engine);
  if (engineCache.size > MAX_CACHED_ENGINES) {
    const oldestKey = engineCache.keys().next().value;
    if (oldestKey) engineCache.delete(oldestKey);
  }
  return engine;
}

function readEngineState(engine: PureTimelineEngine | undefined): TimelineSnapshotState {
  if (!engine) return EMPTY_TIMELINE;
  return {
    threadId: engine.threadId,
    blocks: engine.blocks,
    activeRun: engine.activeRun,
    pendingInteractions: engine.pendingInteractions,
    taskStatus: engine.taskStatus,
    promptTokens: engine.promptTokens,
    cachedTokens: engine.cachedTokens,
    totalInputTokens: engine.totalInputTokens,
    totalOutputTokens: engine.totalOutputTokens,
    totalReasoningTokens: engine.totalReasoningTokens,
    totalCachedTokens: engine.totalCachedTokens,
    contextWindow: engine.contextWindow,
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

function draftKeyFor(threadId: string | null): string {
  return threadId || NEW_DRAFT_KEY;
}

export interface ChatState {
  conversationKey: string;
  activeThreadId: string | null;
  activeThreadLoading: boolean;
  activeThreadError: string | null;
  runError: string | null;
  draftModelId: string | null;
  draftThinkingLevel: ThinkingLevel | null;
  timeline: TimelineSnapshotState;
  promptText: string;
  attachments: StagedAttachment[];
  draftsByThread: Record<string, DraftContent>;
  sendingPrompt: boolean;
  pendingSend: PendingSendMessage | null;
  respondingInteractionId: string | null;
  respondingDecision: ApprovalDecision | null;

  openThread(threadId: string, force?: boolean): Promise<void>;
  startNewChat(workspaceUri?: string | null): void;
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
  draftModelId: null,
  draftThinkingLevel: null,
  timeline: EMPTY_TIMELINE,
  promptText: '',
  attachments: [],
  draftsByThread: {},
  sendingPrompt: false,
  pendingSend: null,
  respondingInteractionId: null,
  respondingDecision: null,

  async openThread(threadId, force = false) {
    const cleanId = threadId.trim();
    if (!cleanId) return;

    const prev = get();
    const sameThread = prev.activeThreadId === cleanId;
    const cachedEngine = engineCache.get(cleanId);

    if (!force && sameThread && !prev.activeThreadLoading && !prev.activeThreadError && cachedEngine) {
      return;
    }

    if (!sameThread) {
      void useDictationStore.getState().stop();
    }

    const prevDraftKey = draftKeyFor(prev.activeThreadId);
    let nextDrafts = prev.draftsByThread;
    if (!sameThread) {
      const hasPrevDraft =
        prev.promptText.length > 0 || prev.attachments.length > 0;
      if (hasPrevDraft) {
        nextDrafts = {
          ...prev.draftsByThread,
          [prevDraftKey]: {
            text: prev.promptText,
            attachments: prev.attachments,
          },
        };
      } else if (prevDraftKey in prev.draftsByThread) {
        const { [prevDraftKey]: _, ...rest } = prev.draftsByThread;
        nextDrafts = rest;
      }
    }
    const restoredDraft = sameThread
      ? { text: prev.promptText, attachments: prev.attachments }
      : (nextDrafts[cleanId] ?? { text: '', attachments: [] });

    const reqSeq = (threadLoadSeq.get(cleanId) ?? 0) + 1;
    threadLoadSeq.set(cleanId, reqSeq);
    loadingThreads.add(cleanId);
    pendingLoadEventsByThread.set(cleanId, []);

    const convKey = sameThread ? prev.conversationKey : nextConversationKey();

    set({
      conversationKey: convKey,
      activeThreadId: cleanId,
      activeThreadLoading: true,
      activeThreadError: null,
      runError: sameThread ? prev.runError : null,
      pendingSend: sameThread ? prev.pendingSend : null,
      draftsByThread: nextDrafts,
      promptText: restoredDraft.text,
      attachments: restoredDraft.attachments,
      timeline: readEngineState(cachedEngine),
    });

    try {
      const snapshot = await orchApi.getThread(cleanId);
      if (threadLoadSeq.get(cleanId) !== reqSeq) {
        return;
      }

      const engine = getOrCreateEngine(cleanId);
      engine.loadSnapshot(snapshot);
      engine.contextWindow = resolveContextWindow(snapshot.thread.modelId);

      const buffered = pendingLoadEventsByThread.get(cleanId) ?? [];
      loadingThreads.delete(cleanId);
      pendingLoadEventsByThread.delete(cleanId);

      for (const ev of buffered) {
        engine.applyEvent(ev);
      }

      useSessionStore.getState().upsertThread(snapshot.thread);

      if (get().activeThreadId === cleanId) {
        const latestRunError =
          engine.activeRun?.status === 'failed'
            ? engine.activeRun.errorMessage || 'Run failed'
            : null;
        set({
          activeThreadLoading: false,
          activeThreadError: null,
          runError: latestRunError,
          timeline: readEngineState(engine),
        });
      }

      if (snapshot.thread.workspaceUri) {
        void useWorkspaceFilesStore
          .getState()
          .loadWorkspaceIndex(snapshot.thread.workspaceUri);
      }
    } catch (err) {
      if (threadLoadSeq.get(cleanId) !== reqSeq) {
        return;
      }
      const buffered = pendingLoadEventsByThread.get(cleanId) ?? [];
      loadingThreads.delete(cleanId);
      pendingLoadEventsByThread.delete(cleanId);

      const existingEngine = engineCache.get(cleanId);
      if (existingEngine) {
        for (const ev of buffered) {
          existingEngine.applyEvent(ev);
        }
      }

      if (get().activeThreadId === cleanId) {
        set({
          activeThreadLoading: false,
          timeline: readEngineState(existingEngine),
          activeThreadError:
            err instanceof Error ? err.message : 'Failed to open thread',
        });
      }
    }
  },

  startNewChat(workspaceUri) {
    void useDictationStore.getState().stop();

    const prev = get();
    const session = useSessionStore.getState();
    const prevDraftKey = draftKeyFor(prev.activeThreadId);
    let nextDrafts = prev.draftsByThread;
    if (prev.activeThreadId != null) {
      const hasPrevDraft =
        prev.promptText.length > 0 || prev.attachments.length > 0;
      if (hasPrevDraft) {
        nextDrafts = {
          ...prev.draftsByThread,
          [prevDraftKey]: {
            text: prev.promptText,
            attachments: prev.attachments,
          },
        };
      } else if (prevDraftKey in prev.draftsByThread) {
        const { [prevDraftKey]: _, ...rest } = prev.draftsByThread;
        nextDrafts = rest;
      }
    }

    const resolvedWs =
      workspaceUri ??
      session.activeWorkspaceUri ??
      session.workspaces[0]?.workspaceUri ??
      null;

    if (workspaceUri !== undefined && workspaceUri !== session.activeWorkspaceUri) {
      void session.setActiveWorkspaceUri(resolvedWs);
    }

    set({
      conversationKey: nextConversationKey(),
      activeThreadId: null,
      activeThreadLoading: false,
      activeThreadError: null,
      runError: null,
      pendingSend: null,
      draftModelId: session.defaultModelId,
      draftThinkingLevel: session.thinkingEffort,
      timeline: EMPTY_TIMELINE,
      draftsByThread: nextDrafts,
      promptText: '',
      attachments: [],
    });

    if (resolvedWs) {
      void useWorkspaceFilesStore.getState().loadWorkspaceIndex(resolvedWs);
    }
  },

  async setThreadModelAndThinking(modelId, thinking) {
    const threadId = get().activeThreadId;
    const session = useSessionStore.getState();

    if (!threadId) {
      set({ draftModelId: modelId, draftThinkingLevel: thinking });
      await session.setDefaultPreferences(modelId, thinking);
      return;
    }

    try {
      const updated = await orchApi.updateThread(threadId, {
        modelId,
        thinkingLevel: thinking,
      });
      await session.setDefaultPreferences(modelId, thinking);
      const engine = engineCache.get(threadId);
      if (engine) {
        engine.contextWindow = resolveContextWindow(updated.modelId);
      }
      if (get().activeThreadId === threadId) {
        set({ timeline: readEngineState(engine) });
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
    const optimisticSend: PendingSendMessage = {
      key: `opt_${Date.now()}`,
      text: text || 'See attached files.',
      attachments: pendingAttachments,
    };

    if (useDictationStore.getState().dictating) {
      void useDictationStore.getState().stop();
    }

    set({
      sendingPrompt: true,
      pendingSend: optimisticSend,
      promptText: '',
      attachments: [],
      activeThreadError: null,
      runError: null,
    });

    try {
      const attachmentInputs =
        pendingAttachments.length > 0
          ? await toAttachmentInputs(pendingAttachments)
          : [];
      const session = useSessionStore.getState();
      let threadId = expectedThreadId;
      const modelId = state.draftModelId ?? session.defaultModelId;
      const thinkingLevel = state.draftThinkingLevel ?? session.thinkingEffort;

      if (!threadId) {
        const wsUri =
          session.activeWorkspaceUri ??
          session.workspaces[0]?.workspaceUri ??
          null;
        const created = await orchApi.createThread({
          workspaceUri: wsUri,
          modelId,
          thinkingLevel,
        });
        session.upsertThread(created);

        threadId = created.id;
        const engine = getOrCreateEngine(threadId);
        engine.contextWindow = resolveContextWindow(created.modelId);

        if (get().conversationKey !== startConvKey) {
          set({ sendingPrompt: false, pendingSend: null });
          return;
        }
        set({
          activeThreadId: threadId,
          timeline: readEngineState(engine),
        });
      }

      const engine = getOrCreateEngine(threadId);
      const activeRun = engine.activeRun;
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
        if (get().conversationKey === startConvKey) {
          set({ sendingPrompt: false, pendingSend: null });
        }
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

        engine.appendOptimisticRun(started.run, started.userBlock);
        if (get().conversationKey === startConvKey) {
          set({
            sendingPrompt: false,
            pendingSend: null,
            timeline: readEngineState(engine),
          });
        }
      }
    } catch (err) {
      if (get().conversationKey === startConvKey) {
        set((s) => ({
          sendingPrompt: false,
          pendingSend: null,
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
    const threadId = get().activeThreadId;
    if (!threadId) return;
    const run = engineCache.get(threadId)?.activeRun;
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
    set({
      respondingInteractionId: interactionId,
      respondingDecision: payload.decision ?? null,
    });
    try {
      await orchApi.respondInteraction(interactionId, payload);
      set({ respondingInteractionId: null, respondingDecision: null });
    } catch (err) {
      set({ respondingInteractionId: null, respondingDecision: null });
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
      engineCache.delete(threadId);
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

    if (loadingThreads.has(targetThreadId)) {
      const queue = pendingLoadEventsByThread.get(targetThreadId) ?? [];
      queue.push(ev);
      pendingLoadEventsByThread.set(targetThreadId, queue);
      return;
    }

    const engine = engineCache.get(targetThreadId);
    if (!engine) {
      return;
    }

    const applied = engine.applyEvent(ev);
    if (!applied) return;

    const snapshot = readEngineState(engine);
    if (get().activeThreadId === targetThreadId) {
      let nextRunError = get().runError;
      if (ev.type === 'run_started') {
        nextRunError = null;
      } else if (ev.type === 'run_finished' && ev.run.status === 'failed') {
        nextRunError = ev.run.errorMessage || 'Run failed';
      }
      set({ timeline: snapshot, runError: nextRunError });
    }

    if (
      ev.type === 'run_started' ||
      ev.type === 'run_finished' ||
      ev.type === 'interaction_required' ||
      ev.type === 'interaction_resolved' ||
      ev.type === 'usage_updated' ||
      ev.type === 'status_updated'
    ) {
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
    }
  },

  clearIfActiveThread(threadId) {
    engineCache.delete(threadId);
    loadingThreads.delete(threadId);
    pendingLoadEventsByThread.delete(threadId);
    threadLoadSeq.delete(threadId);
    if (get().activeThreadId !== threadId) return;
    set((s) => {
      const { [threadId]: _, ...restDrafts } = s.draftsByThread;
      return {
        conversationKey: nextConversationKey(),
        activeThreadId: null,
        activeThreadLoading: false,
        activeThreadError: null,
        runError: null,
        pendingSend: null,
        draftsByThread: restDrafts,
        timeline: EMPTY_TIMELINE,
      };
    });
  },

  reset() {
    engineCache.clear();
    loadingThreads.clear();
    pendingLoadEventsByThread.clear();
    threadLoadSeq.clear();
    set({
      conversationKey: nextConversationKey(),
      activeThreadId: null,
      activeThreadLoading: false,
      activeThreadError: null,
      runError: null,
      pendingSend: null,
      draftModelId: null,
      draftThinkingLevel: null,
      timeline: EMPTY_TIMELINE,
      draftsByThread: {},
      promptText: '',
      attachments: [],
      sendingPrompt: false,
      respondingInteractionId: null,
      respondingDecision: null,
    });
  },
}));
