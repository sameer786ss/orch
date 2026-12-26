import type { UserEventDto } from '@orch/api-client';
import { OrchNative } from '../native/OrchNative';
import { OrchHttpError, isAbortError, orchApi } from './apiClient';
import { useAuthStore } from './authStore';
import { useChatStore } from './chatStore';
import { useDictationStore } from './dictationStore';
import { useSessionStore } from './sessionStore';
import { useTerminalStore } from './terminalStore';
import { useWorkspaceFilesStore } from './workspaceFilesStore';

let eventStreamController: AbortController | null = null;
let eventReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let fcmTokenSub: { remove(): void } | null = null;

export async function syncPushToken(): Promise<void> {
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
}

export async function bootstrapAppSession(force = false): Promise<void> {
  const resolvedWs = await useSessionStore.getState().bootstrap(force);
  void syncPushToken();
  if (resolvedWs) {
    void useWorkspaceFilesStore.getState().loadWorkspaceIndex(resolvedWs);
  }
}

export function startEventStream(): void {
  if (eventStreamController) return;
  if (!useAuthStore.getState().user) return;

  const controller = new AbortController();
  eventStreamController = controller;
  let attempt = 0;
  let lastSeq: string | null = null;

  const handleEvent = (ev: UserEventDto) => {
    attempt = 0;
    if (ev.seq) {
      lastSeq = String(ev.seq);
    }

    const session = useSessionStore.getState();

    if (ev.type === 'resync_required') {
      lastSeq = null;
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
      const activeWs =
        useChatStore.getState().draftWorkspaceUri ??
        session.threads.find((t) => t.id === useChatStore.getState().activeThreadId)
          ?.workspaceUri;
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
      try {
        await orchApi.subscribeEvents(handleEvent, controller.signal, lastSeq);
        attempt = 0;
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
  fcmTokenSub?.remove();
  fcmTokenSub = null;
  void useDictationStore.getState().stop();
  useTerminalStore.getState().disconnect();
  useWorkspaceFilesStore.getState().reset();
  useChatStore.getState().reset();
  useSessionStore.getState().resetSessionData();
}
