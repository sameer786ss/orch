import { create } from 'zustand';
import type {
  BudgetStatusDto,
  ClientLimitsDto,
  ComposioToolkitDto,
  ModelOptionDto,
  ThinkingLevel,
  ThreadSummaryDto,
  ToolPolicyDto,
  WorkspaceRefDto,
} from '@orch/api-client';
import {
  getClientConstants,
  isThinkingLevel,
  sortThreadsDesc,
  upsertThreadInList,
} from '@orch/api-client/pure';
import type { ThemeMode } from '../theme/theme';
import { orchApi } from './apiClient';
import { useAuthStore } from './authStore';
import { OrchPreferences } from './preferences';

const CONSTANTS = getClientConstants();
let prefsLoadedKey: string | null = null;
let inflightPrefsPromise: Promise<void> | null = null;

export interface SessionState {
  bootstrapped: boolean;
  bootstrapping: boolean;
  bootstrapError: string | null;
  lastBootstrappedAt: number;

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
  toolkitsLoaded: boolean;
  toolkitsLoading: boolean;
  toolkitsError: string | null;
  connectingToolkit: string | null;
  disconnectingConnectionId: string | null;

  policies: ToolPolicyDto[];
  policiesLoading: boolean;
  deletingPolicyId: string | null;

  creatingWorkspace: boolean;
  deletingWorkspaceUri: string | null;
  warmingWorkspaceUri: string | null;

  snackbarMessage: string | null;

  loadInitialPreferences(uid?: string): Promise<void>;
  setThemeMode(mode: ThemeMode): Promise<void>;
  setDefaultPreferences(modelId: string, thinking: ThinkingLevel): Promise<void>;
  setActiveWorkspaceUri(uri: string | null): Promise<void>;

  bootstrap(force?: boolean): Promise<string | null>;
  refreshBudget(): Promise<void>;
  refreshWorkspaces(): Promise<void>;
  upsertThread(next: ThreadSummaryDto): void;
  patchThread(threadId: string, updater: (t: ThreadSummaryDto) => ThreadSummaryDto): void;
  removeThread(threadId: string): void;
  setThreads(threads: ThreadSummaryDto[]): void;
  setBudget(budget: BudgetStatusDto | null): void;
  removeWorkspaceLocal(workspaceUri: string): void;

  createWorkspace(params: {
    label: string;
    repoUrl?: string | null;
    initGit?: boolean;
  }): Promise<WorkspaceRefDto>;
  deleteWorkspace(workspaceUri: string): Promise<void>;
  warmWorkspace(workspaceUri: string): Promise<void>;

  loadToolkits(): Promise<void>;
  connectToolkit(slug: string): Promise<void>;
  disconnectToolkit(connectionId: string): Promise<void>;
  loadPolicies(): Promise<void>;
  deletePolicy(policyId: string): Promise<void>;

  showSnackbar(msg: string): void;
  clearSnackbar(): void;
  resetSessionData(): void;
}

export const useSessionStore = create<SessionState>((set, get) => ({
  bootstrapped: false,
  bootstrapping: false,
  bootstrapError: null,
  lastBootstrappedAt: 0,

  themeMode: 'system',
  defaultModelId: CONSTANTS.defaultModelId,
  thinkingEffort: CONSTANTS.defaultThinkingLevel,
  activeWorkspaceUri: null,

  limits: CONSTANTS.attachmentLimits,
  models: CONSTANTS.modelCatalog,
  threads: [],
  workspaces: [],
  budget: null,

  toolkits: [],
  toolkitsLoaded: false,
  toolkitsLoading: false,
  toolkitsError: null,
  connectingToolkit: null,
  disconnectingConnectionId: null,

  policies: [],
  policiesLoading: false,
  deletingPolicyId: null,

  creatingWorkspace: false,
  deletingWorkspaceUri: null,
  warmingWorkspaceUri: null,

  snackbarMessage: null,

  async loadInitialPreferences(uid) {
    const key = uid || '__anon__';
    if (prefsLoadedKey === key) return;
    if (inflightPrefsPromise) {
      await inflightPrefsPromise;
      if (prefsLoadedKey === key) return;
    }

    inflightPrefsPromise = (async () => {
      const mode = await OrchPreferences.getThemeMode();
      if (!uid) {
        set({ themeMode: mode });
        prefsLoadedKey = key;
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
      prefsLoadedKey = key;
    })().finally(() => {
      inflightPrefsPromise = null;
    });

    await inflightPrefsPromise;
  },

  async setThemeMode(mode) {
    set({ themeMode: mode });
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
    if (get().bootstrapping) return get().activeWorkspaceUri;
    if (get().bootstrapped && !force) return get().activeWorkspaceUri;

    const uid = useAuthStore.getState().user?.uid;
    set({ bootstrapping: true, bootstrapError: null });
    try {
      const data = await orchApi.bootstrap();
      const sortedThreads = sortThreadsDesc(data.threads);
      const workspaces = data.workspaces;
      const savedWs = get().activeWorkspaceUri;
      const resolvedWs =
        workspaces.find((w) => w.workspaceUri === savedWs)?.workspaceUri ??
        workspaces[0]?.workspaceUri ??
        null;

      if (resolvedWs !== savedWs && uid) {
        void OrchPreferences.setActiveWorkspaceUri(uid, resolvedWs);
      }

      const models = data.models.length > 0 ? data.models : CONSTANTS.modelCatalog;
      const defaultModelExists = models.some(
        (m) => m.id === get().defaultModelId,
      );
      const resolvedModelId = defaultModelExists
        ? get().defaultModelId
        : (models[0]?.id ?? CONSTANTS.defaultModelId);

      set({
        bootstrapped: true,
        bootstrapping: false,
        lastBootstrappedAt: Date.now(),
        limits: data.limits,
        models,
        threads: sortedThreads,
        workspaces,
        activeWorkspaceUri: resolvedWs,
        defaultModelId: resolvedModelId,
      });

      if (!useAuthStore.getState().profile) {
        void useAuthStore.getState().refreshProfile();
      }
      void get().refreshBudget();
      return resolvedWs;
    } catch (err) {
      set({
        bootstrapping: false,
        bootstrapError:
          err instanceof Error ? err.message : 'Failed to load workspace',
      });
      return null;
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
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to refresh workspaces',
      );
    }
  },

  upsertThread(next) {
    set((s) => ({
      threads: upsertThreadInList(s.threads, next),
    }));
  },

  patchThread(threadId, updater) {
    set((s) => {
      const idx = s.threads.findIndex((t) => t.id === threadId);
      if (idx < 0) return s;
      const prev = s.threads[idx]!;
      const next = updater(prev);
      if (
        next === prev ||
        (next.activeRunId === prev.activeRunId &&
          next.activeRunStatus === prev.activeRunStatus &&
          next.taskStatus === prev.taskStatus &&
          next.lastPromptTokens === prev.lastPromptTokens &&
          next.lastCachedTokens === prev.lastCachedTokens &&
          next.updatedAt === prev.updatedAt &&
          next.title === prev.title &&
          next.modelId === prev.modelId &&
          next.thinkingLevel === prev.thinkingLevel)
      ) {
        return s;
      }
      const mapped = s.threads.map((t, i) => (i === idx ? next : t));
      return {
        threads: next.updatedAt !== prev.updatedAt ? sortThreadsDesc(mapped) : mapped,
      };
    });
  },

  removeThread(threadId) {
    set((s) => ({
      threads: s.threads.filter((t) => t.id !== threadId),
    }));
  },

  setThreads(threads) {
    set({ threads: sortThreadsDesc(threads) });
  },

  setBudget(budget) {
    set({ budget });
  },

  removeWorkspaceLocal(workspaceUri) {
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
        workspaces: [
          ws,
          ...s.workspaces.filter((w) => w.workspaceUri !== ws.workspaceUri),
        ],
      }));
      await get().setActiveWorkspaceUri(ws.workspaceUri);
      return ws;
    } catch (err) {
      set({ creatingWorkspace: false });
      throw err;
    }
  },

  async deleteWorkspace(workspaceUri) {
    set({ deletingWorkspaceUri: workspaceUri });
    try {
      await orchApi.deleteWorkspace(workspaceUri);
      get().removeWorkspaceLocal(workspaceUri);
      set({ deletingWorkspaceUri: null });
      get().showSnackbar('Workspace deleted');
    } catch (err) {
      set({ deletingWorkspaceUri: null });
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to delete workspace',
      );
      throw err;
    }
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

  async loadToolkits() {
    if (get().toolkitsLoading) return;
    set({ toolkitsLoading: true, toolkitsError: null });
    try {
      const toolkits = await orchApi.listComposioToolkits();
      set({ toolkits, toolkitsLoaded: true, toolkitsLoading: false });
    } catch (err) {
      set({
        toolkitsLoaded: true,
        toolkitsLoading: false,
        toolkitsError:
          err instanceof Error ? err.message : 'Failed to load apps',
      });
    }
  },

  async connectToolkit(slug) {
    set({ connectingToolkit: slug, toolkitsError: null });
    try {
      const res = await orchApi.connectComposioToolkit(
        slug,
        `${CONSTANTS.defaultWebAppUrl.replace(/\/+$/, '')}/oauth/composio`,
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
          err instanceof Error ? err.message : 'Failed to connect app',
      });
    } finally {
      set({ connectingToolkit: null });
    }
  },

  async disconnectToolkit(connectionId) {
    if (!connectionId) {
      get().showSnackbar('Unable to disconnect: missing connection ID');
      return;
    }
    set({ disconnectingConnectionId: connectionId });
    try {
      await orchApi.disconnectComposioConnection(connectionId);
      await get().loadToolkits();
    } catch (err) {
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to disconnect app',
      );
    } finally {
      set({ disconnectingConnectionId: null });
    }
  },

  async loadPolicies() {
    set({ policiesLoading: true });
    try {
      const policies = await orchApi.listPolicies();
      set({ policies, policiesLoading: false });
    } catch (err) {
      set({ policiesLoading: false });
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to load tool rules',
      );
    }
  },

  async deletePolicy(policyId) {
    set({ deletingPolicyId: policyId });
    try {
      await orchApi.deletePolicy(policyId);
      set((s) => ({
        deletingPolicyId: null,
        policies: s.policies.filter((p) => p.id !== policyId),
      }));
    } catch (err) {
      set({ deletingPolicyId: null });
      get().showSnackbar(
        err instanceof Error ? err.message : 'Failed to delete rule',
      );
    }
  },

  showSnackbar(msg) {
    set({ snackbarMessage: msg });
  },

  clearSnackbar() {
    set({ snackbarMessage: null });
  },

  resetSessionData() {
    prefsLoadedKey = null;
    set({
      bootstrapped: false,
      bootstrapping: false,
      bootstrapError: null,
      lastBootstrappedAt: 0,
      threads: [],
      workspaces: [],
      models: CONSTANTS.modelCatalog,
      budget: null,
      toolkits: [],
      toolkitsLoaded: false,
      toolkitsLoading: false,
      toolkitsError: null,
      connectingToolkit: null,
      disconnectingConnectionId: null,
      policies: [],
      policiesLoading: false,
      deletingPolicyId: null,
      creatingWorkspace: false,
      deletingWorkspaceUri: null,
      warmingWorkspaceUri: null,
    });
  },
}));
