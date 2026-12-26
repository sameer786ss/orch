import { PermissionsAndroid } from 'react-native';
import { create } from 'zustand';
import type {
  ApprovalDecision,
  BudgetStatusDto,
  ClientLimitsDto,
  ComposioToolkitDto,
  DirEntryDto,
  FileSearchMatchDto,
  InteractionDto,
  ModelOptionDto,
  RunInfoDto,
  ThinkingLevel,
  ThreadStatusDto,
  ThreadSummaryDto,
  TimelineBlockDto,
  ToolPolicyDto,
  UserEventDto,
  WorkspaceRefDto,
} from '@orch/api-client';
import {
  PureTimelineEngine,
  WorkspaceFileIndex,
  getClientConstants,
  isThinkingLevel,
  userEventThreadId,
} from '@orch/api-client/pure';
import { OrchNative } from '../native/OrchNative';
import type { ThemeMode } from '../theme/theme';
import { getApiBaseUrl, isAbortError, orchApi } from './apiClient';
import {
  stagePickedFile,
  toAttachmentInputs,
  type StagedAttachment,
} from './attachmentUploader';
import { useAuthStore } from './authStore';
import { OrchPreferences } from './preferences';

const COMPOSIO_CALLBACK_URL = 'https://orch.live/oauth/composio';
const DICTATION_BAR_COUNT = 28;

function decodeBase64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, '');
  const table =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const len = clean.length;
  let padding = 0;
  if (len >= 2 && clean[len - 1] === '=') padding += 1;
  if (len >= 2 && clean[len - 2] === '=') padding += 1;
  const out = new Uint8Array((len * 3) / 4 - padding);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = table.indexOf(clean[i] || 'A');
    const b = table.indexOf(clean[i + 1] || 'A');
    const c = table.indexOf(clean[i + 2] || 'A');
    const d = table.indexOf(clean[i + 3] || 'A');
    const trip = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < out.length) out[p++] = (trip >> 16) & 0xff;
    if (p < out.length) out[p++] = (trip >> 8) & 0xff;
    if (p < out.length) out[p++] = trip & 0xff;
  }
  return out;
}

const timelineEngine = new PureTimelineEngine();
const workspaceIndexMap = new Map<string, WorkspaceFileIndex>();

let eventStreamController: AbortController | null = null;
let eventReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let dictationWs: WebSocket | null = null;
let audioChunkSub: { remove(): void } | null = null;
let fcmTokenSub: { remove(): void } | null = null;
let terminalWs: WebSocket | null = null;
let activeTerminalWorkspace: string | null = null;
const terminalListeners = new Set<(text: string) => void>();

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

export type TerminalConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'exited'
  | 'error';

export interface AppState {
  bootstrapped: boolean;
  bootstrapping: boolean;
  bootstrapError: string | null;

  themeMode: ThemeMode;
  defaultModelId: string;
  thinkingEffort: ThinkingLevel;
  activeWorkspaceUri: string | null;

  limits: ClientLimitsDto;
  models: ModelOptionDto[];
  threads: ThreadSummaryDto[];
  workspaces: WorkspaceRefDto[];
  budget: BudgetStatusDto | null;
  toolkits: ComposioToolkitDto[];
  toolkitsLoading: boolean;
  toolkitsError: string | null;
  connectingToolkit: string | null;
  policies: ToolPolicyDto[];
  policiesLoading: boolean;

  // Active thread & timeline
  activeThreadId: string | null;
  activeThreadLoading: boolean;
  activeThreadError: string | null;
  draftWorkspaceUri: string | null;
  draftModelId: string | null;
  draftThinkingLevel: ThinkingLevel | null;
  timeline: TimelineSnapshotState;
  promptText: string;
  attachments: StagedAttachment[];
  sendingPrompt: boolean;
  respondingInteractionId: string | null;

  // Workspace explorer state
  workspaceEntries: Record<string, DirEntryDto[]>;
  workspaceFilesLoading: Record<string, boolean>;
  workspaceFileSearch: Record<string, FileSearchMatchDto[]>;
  creatingWorkspace: boolean;
  warmingWorkspaceUri: string | null;

  // Voice dictation
  dictating: boolean;
  dictationConnecting: boolean;
  dictationLevels: number[];
  dictationError: string | null;

  // Sandbox terminal
  terminalStatus: TerminalConnectionStatus;
  terminalError: string | null;
  terminalBuffer: string;

  // Snackbar
  snackbarMessage: string | null;

  // Actions
  loadInitialPreferences(uid?: string): Promise<void>;
  setThemeMode(mode: ThemeMode): Promise<void>;
  setDefaultPreferences(modelId: string, thinking: ThinkingLevel): Promise<void>;
  setActiveWorkspaceUri(uri: string | null): Promise<void>;
  bootstrap(force?: boolean): Promise<void>;
  refreshBudget(): Promise<void>;
  refreshWorkspaces(): Promise<void>;
  resetSessionState(): void;
  startEventStream(): void;
  stopEventStream(): void;
  syncPushToken(): Promise<void>;

  openThread(threadId: string): Promise<void>;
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

  // Workspace & files
  createWorkspace(params: {
    label: string;
    repoUrl?: string | null;
    initGit?: boolean;
  }): Promise<WorkspaceRefDto>;
  deleteWorkspace(workspaceUri: string): Promise<void>;
  warmWorkspace(workspaceUri: string): Promise<void>;
  loadWorkspaceDir(workspaceUri: string, dir?: string): Promise<DirEntryDto[]>;
  searchWorkspaceFiles(workspaceUri: string, query: string): Promise<FileSearchMatchDto[]>;
  getIndexedFilePaths(workspaceUri: string): string[];

  // Connectors & policies
  loadToolkits(): Promise<void>;
  connectToolkit(slug: string): Promise<void>;
  disconnectToolkit(connectionId: string): Promise<void>;
  loadPolicies(): Promise<void>;
  deletePolicy(policyId: string): Promise<void>;

  // Dictation
  startDictation(): Promise<void>;
  stopDictation(): Promise<void>;

  // Terminal
  connectTerminal(workspaceUri: string, cols: number, rows: number): Promise<void>;
  sendTerminalInput(text: string): void;
  resizeTerminal(cols: number, rows: number): void;
  disconnectTerminal(): void;
  addTerminalListener(cb: (chunk: string) => void): () => void;

  showSnackbar(msg: string): void;
  clearSnackbar(): void;
}

const CONSTANTS = getClientConstants();

function upsertThreadSummary(
  threads: ThreadSummaryDto[],
  next: ThreadSummaryDto,
): ThreadSummaryDto[] {
  const idx = threads.findIndex((t) => t.id === next.id);
  const updated =
    idx >= 0
      ? threads.map((t, i) => (i === idx ? next : t))
      : [next, ...threads];
  return [...updated].sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );
}

function getOrCreateWorkspaceIndex(uri: string): WorkspaceFileIndex {
  let idx = workspaceIndexMap.get(uri);
  if (!idx) {
    idx = new WorkspaceFileIndex();
    workspaceIndexMap.set(uri, idx);
  }
  return idx;
}

export const useAppStore = create<AppState>((set, get) => ({
  bootstrapped: false,
  bootstrapping: false,
  bootstrapError: null,

  themeMode: 'system',
  defaultModelId: CONSTANTS.defaultModelId,
  thinkingEffort: CONSTANTS.defaultThinkingLevel,
  activeWorkspaceUri: null,

  limits: CONSTANTS.attachmentLimits,
  models: [],
  threads: [],
  workspaces: [],
  budget: null,
  toolkits: [],
  toolkitsLoading: false,
  toolkitsError: null,
  connectingToolkit: null,
  policies: [],
  policiesLoading: false,

  activeThreadId: null,
  activeThreadLoading: false,
  activeThreadError: null,
  draftWorkspaceUri: null,
  draftModelId: null,
  draftThinkingLevel: null,
  timeline: readEngineState(),
  promptText: '',
  attachments: [],
  sendingPrompt: false,
  respondingInteractionId: null,

  workspaceEntries: {},
  workspaceFilesLoading: {},
  workspaceFileSearch: {},
  creatingWorkspace: false,
  warmingWorkspaceUri: null,

  dictating: false,
  dictationConnecting: false,
  dictationLevels: new Array(DICTATION_BAR_COUNT).fill(0.08),
  dictationError: null,

  terminalStatus: 'idle',
  terminalError: null,
  terminalBuffer: '',

  snackbarMessage: null,

  async loadInitialPreferences(uid) {
    const mode = await OrchPreferences.getThemeMode();
    try {
      OrchNative.setSystemNightMode(mode);
    } catch {
      // Ignore pre-init UiModeManager call
    }
    if (!uid) {
      set({ themeMode: mode });
      return;
    }
    const [savedModel, savedThinking, savedWorkspace] = await Promise.all([
      OrchPreferences.getDefaultModel(uid),
      OrchPreferences.getThinkingEffort(uid),
      OrchPreferences.getActiveWorkspaceUri(uid),
    ]);
    set({
      themeMode: mode,
      defaultModelId: savedModel || CONSTANTS.defaultModelId,
      thinkingEffort: isThinkingLevel(savedThinking)
        ? savedThinking
        : CONSTANTS.defaultThinkingLevel,
      activeWorkspaceUri: savedWorkspace,
    });
  },

  async setThemeMode(mode) {
    set({ themeMode: mode });
    try {
      OrchNative.setSystemNightMode(mode);
    } catch {
      // Safe fallback
    }
    await OrchPreferences.setThemeMode(mode);
  },

  async setDefaultPreferences(modelId, thinking) {
    const uid = useAuthStore.getState().user?.uid || '';
    set({ defaultModelId: modelId, thinkingEffort: thinking });
    if (uid) {
      await Promise.all([
        OrchPreferences.setDefaultModel(uid, modelId),
        OrchPreferences.setThinkingEffort(uid, thinking),
      ]);
    }
  },

  async setActiveWorkspaceUri(uri) {
    const uid = useAuthStore.getState().user?.uid || '';
    set({ activeWorkspaceUri: uri });
    if (uid) {
      await OrchPreferences.setActiveWorkspaceUri(uid, uri);
    }
  },

  async bootstrap(force = false) {
    if (get().bootstrapping) return;
    if (get().bootstrapped && !force) return;

    const uid = useAuthStore.getState().user?.uid;
    await get().loadInitialPreferences(uid);

    set({ bootstrapping: true, bootstrapError: null });
    try {
      const data = await orchApi.bootstrap();
      const sortedThreads = [...data.threads].sort(
        (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
      );
      const workspaces = data.workspaces;
      const savedWs = get().activeWorkspaceUri;
      const resolvedWs =
        workspaces.find((w) => w.workspaceUri === savedWs)?.workspaceUri ??
        workspaces[0]?.workspaceUri ??
        null;

      if (resolvedWs !== savedWs && uid) {
        void OrchPreferences.setActiveWorkspaceUri(uid, resolvedWs);
      }

      const defaultModelExists = data.models.some(
        (m) => m.id === get().defaultModelId,
      );
      const resolvedModelId = defaultModelExists
        ? get().defaultModelId
        : (data.models[0]?.id ?? CONSTANTS.defaultModelId);

      set({
        bootstrapped: true,
        bootstrapping: false,
        limits: data.limits,
        models: data.models,
        threads: sortedThreads,
        workspaces,
        activeWorkspaceUri: resolvedWs,
        defaultModelId: resolvedModelId,
      });

      void get().refreshBudget();
      void get().syncPushToken();
      if (resolvedWs) {
        void get().loadWorkspaceDir(resolvedWs);
      }
    } catch (err) {
      set({
        bootstrapping: false,
        bootstrapError:
          err instanceof Error ? err.message : 'Failed to load workspace',
      });
    }
  },

  async refreshBudget() {
    try {
      const budget = await orchApi.getBudget();
      set({ budget });
    } catch {
      // Non-fatal
    }
  },

  async refreshWorkspaces() {
    try {
      const workspaces = await orchApi.listWorkspaces();
      const current = get().activeWorkspaceUri;
      const stillValid = workspaces.some((w) => w.workspaceUri === current);
      set({
        workspaces,
        activeWorkspaceUri: stillValid
          ? current
          : (workspaces[0]?.workspaceUri ?? null),
      });
    } catch {
      // Keep existing list
    }
  },

  resetSessionState() {
    get().stopEventStream();
    void get().stopDictation();
    get().disconnectTerminal();
    timelineEngine.clear();
    workspaceIndexMap.clear();
    set({
      bootstrapped: false,
      bootstrapping: false,
      bootstrapError: null,
      threads: [],
      workspaces: [],
      models: [],
      budget: null,
      toolkits: [],
      policies: [],
      activeThreadId: null,
      activeThreadLoading: false,
      activeThreadError: null,
      timeline: readEngineState(),
      promptText: '',
      attachments: [],
      workspaceEntries: {},
      workspaceFileSearch: {},
    });
  },

  async syncPushToken() {
    try {
      fcmTokenSub?.remove();
      fcmTokenSub = OrchNative.addListener('onFcmToken', ({ token }) => {
        if (token && useAuthStore.getState().user) {
          void orchApi.registerPushToken(token).catch(() => {});
        }
      });
      const token = await OrchNative.getFcmToken();
      if (token && useAuthStore.getState().user) {
        await orchApi.registerPushToken(token);
      }
    } catch {
      // Safe fallback when notifications permission denied or GMS unavailable
    }
  },

  startEventStream() {
    if (eventStreamController) return;
    if (!useAuthStore.getState().user) return;

    const controller = new AbortController();
    eventStreamController = controller;
    let attempt = 0;
    let lastSeq: string | null = null;

    const handleEvent = (ev: UserEventDto) => {
      if (ev.seq) {
        lastSeq = String(ev.seq);
      }

      if (ev.type === 'resync_required') {
        void get().bootstrap(true);
        if (get().activeThreadId) {
          void get().openThread(get().activeThreadId!);
        }
        return;
      }

      if (ev.type === 'thread_created' || ev.type === 'thread_updated') {
        set((s) => ({
          threads: upsertThreadSummary(s.threads, ev.thread),
        }));
      } else if (ev.type === 'thread_deleted') {
        set((s) => ({
          threads: s.threads.filter((t) => t.id !== ev.threadId),
        }));
        if (get().activeThreadId === ev.threadId) {
          timelineEngine.clear();
          set({ activeThreadId: null, timeline: readEngineState() });
        }
      } else if (ev.type === 'budget_updated') {
        set({ budget: ev.budget });
      } else if (ev.type === 'workspace_deleted') {
        set((s) => {
          const nextWs = s.workspaces.filter((w) => w.workspaceUri !== ev.workspaceUri);
          return {
            workspaces: nextWs,
            activeWorkspaceUri:
              s.activeWorkspaceUri === ev.workspaceUri
                ? (nextWs[0]?.workspaceUri ?? null)
                : s.activeWorkspaceUri,
          };
        });
      } else if (ev.type === 'workspace_files_changed') {
        void get().loadWorkspaceDir(ev.workspaceUri);
      }

      const targetThreadId = userEventThreadId(ev);
      if (targetThreadId && targetThreadId === timelineEngine.threadId) {
        const applied = timelineEngine.applyEvent(ev);
        if (applied) {
          const snapshot = readEngineState();
          set((s) => {
            // Mirror run state / token metrics back into thread list summary
            const threads = s.threads.map((t) => {
              if (t.id !== targetThreadId) return t;
              return {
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
              };
            });
            return { timeline: snapshot, threads };
          });
        }
      }
    };

    const runLoop = async () => {
      while (!controller.signal.aborted) {
        try {
          await orchApi.subscribeEvents(handleEvent, controller.signal, lastSeq);
          attempt = 0;
        } catch (err) {
          if (controller.signal.aborted || isAbortError(err)) break;
          attempt = Math.min(attempt + 1, 6);
        }
        if (controller.signal.aborted) break;
        const delayMs = Math.min(30_000, 1000 * Math.pow(2, attempt));
        await new Promise<void>((resolve) => {
          eventReconnectTimer = setTimeout(resolve, delayMs);
        });
      }
    };

    void runLoop();
  },

  stopEventStream() {
    if (eventReconnectTimer) {
      clearTimeout(eventReconnectTimer);
      eventReconnectTimer = null;
    }
    if (eventStreamController) {
      eventStreamController.abort();
      eventStreamController = null;
    }
  },

  async openThread(threadId) {
    set({
      activeThreadId: threadId,
      activeThreadLoading: true,
      activeThreadError: null,
    });
    try {
      const snapshot = await orchApi.getThread(threadId);
      const model = get().models.find((m) => m.id === snapshot.thread.modelId);
      timelineEngine.loadSnapshot(snapshot);
      if (model) {
        timelineEngine.contextWindow = model.contextWindow;
      }
      set((s) => ({
        activeThreadLoading: false,
        timeline: readEngineState(),
        threads: upsertThreadSummary(s.threads, snapshot.thread),
      }));
      if (snapshot.thread.workspaceUri) {
        void get().loadWorkspaceDir(snapshot.thread.workspaceUri);
      }
    } catch (err) {
      set({
        activeThreadLoading: false,
        activeThreadError:
          err instanceof Error ? err.message : 'Failed to open thread',
      });
    }
  },

  startNewChat(workspaceUri) {
    timelineEngine.clear();
    const resolvedWs =
      workspaceUri ??
      get().activeWorkspaceUri ??
      get().workspaces[0]?.workspaceUri ??
      null;
    set({
      activeThreadId: null,
      activeThreadLoading: false,
      activeThreadError: null,
      draftWorkspaceUri: resolvedWs,
      draftModelId: get().defaultModelId,
      draftThinkingLevel: get().thinkingEffort,
      timeline: readEngineState(),
      attachments: [],
    });
    if (resolvedWs) {
      void get().loadWorkspaceDir(resolvedWs);
    }
  },

  async setDraftWorkspace(workspaceUri) {
    set({ draftWorkspaceUri: workspaceUri });
    await get().setActiveWorkspaceUri(workspaceUri);
    void get().loadWorkspaceDir(workspaceUri);
  },

  async setThreadModelAndThinking(modelId, thinking) {
    const threadId = get().activeThreadId;
    await get().setDefaultPreferences(modelId, thinking);
    if (!threadId) {
      set({ draftModelId: modelId, draftThinkingLevel: thinking });
      return;
    }
    try {
      const updated = await orchApi.updateThread(threadId, {
        modelId,
        thinkingLevel: thinking,
      });
      const model = get().models.find((m) => m.id === updated.modelId);
      if (model) {
        timelineEngine.contextWindow = model.contextWindow;
      }
      set((s) => ({
        threads: upsertThreadSummary(s.threads, updated),
        timeline: readEngineState(),
      }));
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to update model',
      );
    }
  },

  setPromptText(text) {
    set({ promptText: text });
  },

  async attachFile(file) {
    const state = get();
    const thread = state.activeThreadId
      ? state.threads.find((t) => t.id === state.activeThreadId)
      : null;
    const modelId =
      thread?.modelId ?? state.draftModelId ?? state.defaultModelId;
    const model = state.models.find((m) => m.id === modelId);

    const staged = await stagePickedFile({
      uri: file.uri,
      name: file.name,
      mime: file.mime,
      sizeBytes: file.sizeBytes,
      existing: state.attachments,
      limits: state.limits,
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
    const attachments = state.attachments;
    if ((!text && attachments.length === 0) || state.sendingPrompt) return;

    const attachmentInputs = toAttachmentInputs(attachments);
    set({
      sendingPrompt: true,
      promptText: '',
      attachments: [],
      activeThreadError: null,
    });

    try {
      let threadId = state.activeThreadId;
      const modelId = state.draftModelId ?? state.defaultModelId;
      const thinkingLevel = state.draftThinkingLevel ?? state.thinkingEffort;

      if (!threadId) {
        const wsUri =
          state.draftWorkspaceUri ??
          state.activeWorkspaceUri ??
          state.workspaces[0]?.workspaceUri ??
          null;
        const created = await orchApi.createThread({
          workspaceUri: wsUri,
          modelId,
          thinkingLevel,
        });
        threadId = created.id;
        timelineEngine.threadId = threadId;
        const model = state.models.find((m) => m.id === created.modelId);
        if (model) timelineEngine.contextWindow = model.contextWindow;
        set((s) => ({
          activeThreadId: threadId,
          threads: upsertThreadSummary(s.threads, created),
        }));
      }

      const activeRun = timelineEngine.activeRun;
      const running =
        activeRun != null &&
        (activeRun.status === 'running' || activeRun.status === 'waiting_interaction');

      if (running) {
        await orchApi.steerThread(threadId, {
          text: text || '(attachment)',
          attachments: attachmentInputs.length > 0 ? attachmentInputs : undefined,
        });
        get().showSnackbar('Steering message queued');
      } else {
        const activeThread = get().threads.find((t) => t.id === threadId);
        const started = await orchApi.startRun(threadId, {
          text,
          modelId: activeThread?.modelId ?? modelId,
          thinkingLevel: activeThread?.thinkingLevel ?? thinkingLevel,
          attachments: attachmentInputs.length > 0 ? attachmentInputs : undefined,
        });
        timelineEngine.applyEvent({
          seq: Date.now(),
          type: 'block_started',
          threadId,
          block: started.userBlock,
        });
        timelineEngine.applyEvent({
          seq: Date.now() + 1,
          type: 'run_started',
          threadId,
          run: started.run,
        });
        set({ timeline: readEngineState() });
      }
      set({ sendingPrompt: false });
    } catch (err) {
      set({
        sendingPrompt: false,
        promptText: text,
        attachments,
        activeThreadError:
          err instanceof Error ? err.message : 'Failed to send prompt',
      });
    }
  },

  async cancelActiveRun() {
    const run = timelineEngine.activeRun;
    if (!run) return;
    try {
      await orchApi.cancelRun(run.id);
    } catch (err) {
      get().showSnackbar(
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
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to respond',
      );
    }
  },

  async deleteThread(threadId) {
    try {
      await orchApi.deleteThread(threadId);
      set((s) => ({
        threads: s.threads.filter((t) => t.id !== threadId),
      }));
      if (get().activeThreadId === threadId) {
        timelineEngine.clear();
        set({ activeThreadId: null, timeline: readEngineState() });
      }
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to delete run',
      );
    }
  },

  async renameThread(threadId, title) {
    const trimmed = title.trim();
    if (!trimmed) return;
    try {
      const updated = await orchApi.updateThread(threadId, { title: trimmed });
      set((s) => ({
        threads: upsertThreadSummary(s.threads, updated),
      }));
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to rename run',
      );
    }
  },

  async createWorkspace({ label, repoUrl, initGit }) {
    set({ creatingWorkspace: true });
    try {
      const ws = await orchApi.createWorkspace({
        label: label.trim(),
        repoUrl: repoUrl?.trim() || null,
        initGit: initGit ?? false,
      });
      set((s) => ({
        creatingWorkspace: false,
        workspaces: [ws, ...s.workspaces.filter((w) => w.workspaceUri !== ws.workspaceUri)],
      }));
      await get().setActiveWorkspaceUri(ws.workspaceUri);
      void get().loadWorkspaceDir(ws.workspaceUri);
      return ws;
    } catch (err) {
      set({ creatingWorkspace: false });
      throw err;
    }
  },

  async deleteWorkspace(workspaceUri) {
    await orchApi.deleteWorkspace(workspaceUri);
    set((s) => {
      const next = s.workspaces.filter((w) => w.workspaceUri !== workspaceUri);
      return {
        workspaces: next,
        activeWorkspaceUri:
          s.activeWorkspaceUri === workspaceUri
            ? (next[0]?.workspaceUri ?? null)
            : s.activeWorkspaceUri,
      };
    });
  },

  async warmWorkspace(workspaceUri) {
    set({ warmingWorkspaceUri: workspaceUri });
    try {
      await orchApi.warmWorkspace(workspaceUri);
      get().showSnackbar('Workspace sandbox ready');
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to wake workspace',
      );
    } finally {
      set({ warmingWorkspaceUri: null });
    }
  },

  async loadWorkspaceDir(workspaceUri, dir) {
    const key = dir ? `${workspaceUri}::${dir}` : workspaceUri;
    set((s) => ({
      workspaceFilesLoading: { ...s.workspaceFilesLoading, [key]: true },
    }));
    try {
      const res = await orchApi.listFiles(workspaceUri, dir);
      const sorted = [...res.entries].sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      if (!dir) {
        getOrCreateWorkspaceIndex(workspaceUri).replaceEntries(sorted);
      }
      set((s) => ({
        workspaceEntries: { ...s.workspaceEntries, [key]: sorted },
        workspaceFilesLoading: { ...s.workspaceFilesLoading, [key]: false },
      }));
      return sorted;
    } catch {
      set((s) => ({
        workspaceFilesLoading: { ...s.workspaceFilesLoading, [key]: false },
      }));
      return get().workspaceEntries[key] ?? [];
    }
  },

  async searchWorkspaceFiles(workspaceUri, query) {
    const trimmed = query.trim();
    if (!trimmed) {
      set((s) => ({
        workspaceFileSearch: { ...s.workspaceFileSearch, [workspaceUri]: [] },
      }));
      return [];
    }
    try {
      const res = await orchApi.searchFiles(workspaceUri, trimmed);
      set((s) => ({
        workspaceFileSearch: {
          ...s.workspaceFileSearch,
          [workspaceUri]: res.matches,
        },
      }));
      return res.matches;
    } catch {
      return [];
    }
  },

  getIndexedFilePaths(workspaceUri) {
    return getOrCreateWorkspaceIndex(workspaceUri).allFilePaths();
  },

  async loadToolkits() {
    set({ toolkitsLoading: true, toolkitsError: null });
    try {
      const toolkits = await orchApi.listComposioToolkits();
      set({ toolkits, toolkitsLoading: false });
    } catch (err) {
      set({
        toolkitsLoading: false,
        toolkitsError:
          err instanceof Error ? err.message : 'Failed to load connectors',
      });
    }
  },

  async connectToolkit(slug) {
    set({ connectingToolkit: slug, toolkitsError: null });
    try {
      const res = await orchApi.connectComposioToolkit(
        slug,
        COMPOSIO_CALLBACK_URL,
      );
      if (res.redirectUrl) {
        const outcome = await useAuthStore
          .getState()
          .openComposioConnect(res.redirectUrl);
        if (outcome === 'error') {
          set({ toolkitsError: 'Connector authorization failed' });
        }
      }
      await get().loadToolkits();
    } catch (err) {
      set({
        toolkitsError:
          err instanceof Error ? err.message : 'Failed to connect tool',
      });
    } finally {
      set({ connectingToolkit: null });
    }
  },

  async disconnectToolkit(connectionId) {
    try {
      await orchApi.disconnectComposioConnection(connectionId);
      await get().loadToolkits();
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to disconnect',
      );
    }
  },

  async loadPolicies() {
    set({ policiesLoading: true });
    try {
      const policies = await orchApi.listPolicies();
      set({ policies, policiesLoading: false });
    } catch {
      set({ policiesLoading: false });
    }
  },

  async deletePolicy(policyId) {
    try {
      await orchApi.deletePolicy(policyId);
      set((s) => ({
        policies: s.policies.filter((p) => p.id !== policyId),
      }));
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to delete rule',
      );
    }
  },

  async startDictation() {
    if (get().dictating || get().dictationConnecting) return;

    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    );
    if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
      set({ dictationError: 'Microphone permission is required for dictation' });
      return;
    }

    set({
      dictationConnecting: true,
      dictationError: null,
      dictationLevels: new Array(DICTATION_BAR_COUNT).fill(0.08),
    });

    const basePrompt = get().promptText.trimEnd();
    let finalizedSegments: string[] = [];

    try {
      const { token } = await orchApi.getTranscribeToken();
      const wsUrl = `wss://streaming.assemblyai.com/v3/ws?token=${encodeURIComponent(token)}&sample_rate=16000&format_turns=true`;
      const ws = new WebSocket(wsUrl);
      dictationWs = ws;

      ws.onmessage = (event) => {
        if (typeof event.data !== 'string') return;
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            transcript?: string;
            end_of_turn?: boolean;
            turn_is_formatted?: boolean;
            error?: string;
          };
          if (msg.type === 'Turn') {
            const transcript = (msg.transcript || '').trim();
            if (msg.end_of_turn && msg.turn_is_formatted && transcript) {
              finalizedSegments = [...finalizedSegments, transcript];
            }
            const combined = msg.end_of_turn && msg.turn_is_formatted
              ? finalizedSegments.join(' ')
              : [...finalizedSegments, transcript].filter(Boolean).join(' ');
            const fullText = basePrompt
              ? combined
                ? `${basePrompt} ${combined}`
                : basePrompt
              : combined;
            set({ promptText: fullText });
          } else if (msg.type === 'error' && msg.error) {
            set({ dictationError: msg.error });
            void get().stopDictation();
          }
        } catch {
          // Ignore malformed WS frames
        }
      };

      ws.onerror = () => {
        set({ dictationError: 'Voice transcription connection failed' });
        void get().stopDictation();
      };

      ws.onopen = async () => {
        try {
          audioChunkSub?.remove();
          audioChunkSub = OrchNative.addListener('onAudioChunk', ({ pcmBase64, level }) => {
            if (dictationWs?.readyState === WebSocket.OPEN) {
              const bytes = decodeBase64ToBytes(pcmBase64);
              dictationWs.send(bytes.buffer as ArrayBuffer);
            }
            set((s) => ({
              dictationLevels: [...s.dictationLevels.slice(1), Math.max(0.08, level)],
            }));
          });
          await OrchNative.startAudioCapture();
          set({ dictating: true, dictationConnecting: false });
        } catch (err) {
          set({
            dictating: false,
            dictationConnecting: false,
            dictationError:
              err instanceof Error ? err.message : 'Microphone failed to start',
          });
          void get().stopDictation();
        }
      };
    } catch (err) {
      set({
        dictating: false,
        dictationConnecting: false,
        dictationError:
          err instanceof Error ? err.message : 'Failed to start dictation',
      });
    }
  },

  async stopDictation() {
    audioChunkSub?.remove();
    audioChunkSub = null;
    try {
      OrchNative.stopAudioCapture();
    } catch {
      // Ignore
    }
    const ws = dictationWs;
    dictationWs = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'Terminate' }));
        }
        ws.close();
      } catch {
        // Ignore
      }
    }
    set({
      dictating: false,
      dictationConnecting: false,
      dictationLevels: new Array(DICTATION_BAR_COUNT).fill(0.08),
    });
  },

  async connectTerminal(workspaceUri, cols, rows) {
    if (
      terminalWs &&
      activeTerminalWorkspace === workspaceUri &&
      (terminalWs.readyState === WebSocket.OPEN ||
        terminalWs.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    get().disconnectTerminal();
    activeTerminalWorkspace = workspaceUri;
    set({ terminalStatus: 'connecting', terminalError: null, terminalBuffer: '' });

    const token = await useAuthStore.getState().getFreshToken(false);
    const httpBase = getApiBaseUrl().replace(/^https:/, 'wss:').replace(/^http:/, 'ws:');
    const url = `${httpBase}/v1/terminal/ws?workspaceUri=${encodeURIComponent(workspaceUri)}&cols=${cols}&rows=${rows}`;

    const WS = WebSocket as unknown as {
      new (
        u: string,
        protocols?: string | string[],
        options?: { headers?: Record<string, string> },
      ): WebSocket;
    };
    const ws = new WS(
      url,
      undefined,
      token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    );
    ws.binaryType = 'arraybuffer';
    terminalWs = ws;

    const decoder = new TextDecoder();

    ws.onopen = () => {
      if (terminalWs === ws) {
        set({ terminalStatus: 'connected', terminalError: null });
      }
    };

    ws.onmessage = (event) => {
      if (terminalWs !== ws) return;
      if (typeof event.data === 'string') {
        try {
          const frame = JSON.parse(event.data) as {
            type?: string;
            message?: string;
            code?: number;
          };
          if (frame.type === 'exit') {
            set({ terminalStatus: 'exited' });
          } else if (frame.type === 'error') {
            set({
              terminalStatus: 'error',
              terminalError: frame.message || 'Terminal error',
            });
          }
        } catch {
          for (const cb of terminalListeners) cb(event.data);
        }
      } else if (event.data instanceof ArrayBuffer) {
        const text = decoder.decode(new Uint8Array(event.data), { stream: true });
        if (text) {
          set((s) => ({
            terminalBuffer: (s.terminalBuffer + text).slice(-24_000),
          }));
          for (const cb of terminalListeners) cb(text);
        }
      }
    };

    ws.onerror = () => {
      if (terminalWs === ws) {
        set({
          terminalStatus: 'error',
          terminalError: 'Terminal WebSocket connection failed',
        });
      }
    };

    ws.onclose = () => {
      if (terminalWs === ws) {
        terminalWs = null;
        if (get().terminalStatus === 'connected' || get().terminalStatus === 'connecting') {
          set({ terminalStatus: 'exited' });
        }
      }
    };
  },

  sendTerminalInput(text) {
    if (!terminalWs || terminalWs.readyState !== WebSocket.OPEN) return;
    const encoder = new TextEncoder();
    const bytes = encoder.encode(text);
    terminalWs.send(bytes.buffer);
  },

  resizeTerminal(cols, rows) {
    if (!terminalWs || terminalWs.readyState !== WebSocket.OPEN) return;
    terminalWs.send(JSON.stringify({ type: 'resize', cols, rows }));
  },

  disconnectTerminal() {
    activeTerminalWorkspace = null;
    if (terminalWs) {
      try {
        terminalWs.close();
      } catch {
        // Ignore
      }
      terminalWs = null;
    }
    set({ terminalStatus: 'idle', terminalError: null });
  },

  addTerminalListener(cb) {
    terminalListeners.add(cb);
    return () => {
      terminalListeners.delete(cb);
    };
  },

  showSnackbar(msg) {
    set({ snackbarMessage: msg });
  },

  clearSnackbar() {
    set({ snackbarMessage: null });
  },
}));
