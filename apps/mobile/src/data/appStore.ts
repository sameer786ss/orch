import type { UserEventDto } from '@orch/api-client';
import { OrchNative } from '../native/OrchNative';
import { OrchHttpError, isAbortError, orchApi } from './apiClient';
import { useAuthStore } from './authStore';
import { useChatStore } from './chatStore';
import { useDictationStore } from './dictationStore';
import { resolveChatWorkspaceUriSnapshot } from './selectors';
import { useSessionStore } from './sessionStore';
import { useTerminalStore } from './terminalStore';
import { useWorkspaceFilesStore } from './workspaceFilesStore';

const FOREGROUND_BOOTSTRAP_TTL_MS = 25_000;

let eventStreamController: AbortController | null = null;
let eventReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let persistedLastSeq: string | null = null;
let lastRegisteredPushToken: string | null = null;
let fcmTokenSub: { remove(): void } | null = null;

async function syncPushToken(): Promise<void> {
  try {
    if (!fcmTokenSub) {
      fcmTokenSub = OrchNative.addListener('onFcmToken', ({ token }) => {
        if (token && token !== lastRegisteredPushToken && useAuthStore.getState().user) {
          lastRegisteredPushToken = token;
          void orchApi.registerPushToken(token).catch(() => {
            lastRegisteredPushToken = null;
          });
        }
      });
    }
    const token = await OrchNative.getFcmToken();
    if (token && token !== lastRegisteredPushToken && useAuthStore.getState().user) {
      lastRegisteredPushToken = token;
      await orchApi.registerPushToken(token).catch(() => {
        lastRegisteredPushToken = null;
      });
    }
  } catch {
    // Non-fatal when notifications permission denied or GMS unavailable
  }
}

export async function bootstrapAppSession(force = false): Promise<void> {
  const resolvedWs = await useSessionStore.getState().bootstrap(force);
  void syncPushToken();
  if (resolvedWs) {
    void useWorkspaceFilesStore.getState().loadWorkspaceIndex(resolvedWs);
  }
}

export function handleAppForeground(): void {
  if (!useAuthStore.getState().user) return;
  startEventStream();

  const { lastBootstrappedAt, bootstrapped } = useSessionStore.getState();
  const stale = !bootstrapped || Date.now() - lastBootstrappedAt > FOREGROUND_BOOTSTRAP_TTL_MS;
  if (stale) {
    void bootstrapAppSession(true);
  }

  const activeThreadId = useChatStore.getState().activeThreadId;
  if (activeThreadId) {
    void useChatStore.getState().openThread(activeThreadId, true);
  }
}

export function handleAppBackground(): void {
  stopEventStream();
  void useDictationStore.getState().stop();
}

export function startEventStream(): void {
  if (eventStreamController) return;
  if (!useAuthStore.getState().user) return;

  const controller = new AbortController();
  eventStreamController = controller;
  let attempt = 0;

  const handleEvent = (ev: UserEventDto) => {
    attempt = 0;
    if (ev.seq) {
      persistedLastSeq = String(ev.seq);
    }

    const session = useSessionStore.getState();

    if (ev.type === 'resync_required') {
      persistedLastSeq = null;
      void bootstrapAppSession(true);
      const activeThreadId = useChatStore.getState().activeThreadId;
      if (activeThreadId) {
        void useChatStore.getState().openThread(activeThreadId, true);
      }
      return;
    }

    if (ev.type === 'thread_created' || ev.type === 'thread_updated') {
      session.upsertThread(ev.thread);
    } else if (ev.type === 'thread_deleted') {
      session.removeThread(ev.threadId);
      useChatStore.getState().clearIfActiveThread(ev.threadId);
      return;
    } else if (ev.type === 'budget_updated') {
      session.setBudget(ev.budget);
      return;
    } else if (ev.type === 'workspace_deleted') {
      session.removeWorkspaceLocal(ev.workspaceUri);
      const activeWs = resolveChatWorkspaceUriSnapshot();
      if (activeWs === ev.workspaceUri && !useChatStore.getState().activeThreadId) {
        useChatStore.getState().startNewChat(null);
      }
      return;
    } else if (ev.type === 'workspace_files_changed') {
      useWorkspaceFilesStore
        .getState()
        .applyFilesChanged(ev.workspaceUri, ev.paths, ev.fullRescan);
      return;
    }

    useChatStore.getState().applyStreamEvent(ev);
  };

  const runLoop = async () => {
    while (!controller.signal.aborted) {
      const startedAt = Date.now();
      try {
        await orchApi.subscribeEvents(
          handleEvent,
          controller.signal,
          persistedLastSeq,
          (sseId) => {
            persistedLastSeq = sseId;
          },
        );
        if (Date.now() - startedAt > 5_000) {
          attempt = 0;
        } else {
          attempt = Math.min(attempt + 1, 6);
        }
      } catch (err) {
        if (controller.signal.aborted || isAbortError(err)) break;
        if (err instanceof OrchHttpError && err.status === 401) {
          void useAuthStore.getState().handleSessionRevoked();
          break;
        }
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
}

export function stopEventStream(): void {
  if (eventReconnectTimer) {
    clearTimeout(eventReconnectTimer);
    eventReconnectTimer = null;
  }
  if (eventStreamController) {
    eventStreamController.abort();
    eventStreamController = null;
  }
}

export function resetSessionState(): void {
  stopEventStream();
  persistedLastSeq = null;
  lastRegisteredPushToken = null;
  fcmTokenSub?.remove();
  fcmTokenSub = null;
  void useDictationStore.getState().stop();
  useTerminalStore.getState().disconnect();
  useWorkspaceFilesStore.getState().reset();
  useChatStore.getState().reset();
  useSessionStore.getState().resetSessionData();
}
