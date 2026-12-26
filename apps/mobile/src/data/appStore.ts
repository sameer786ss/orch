import { createUserEventStreamController, type UserEventDto } from '@orch/api-client';
import { OrchNative } from '../../modules/orch-native';
import { orchApi } from './apiClient';
import { useAuthStore } from './authStore';
import { useChatStore } from './chatStore';
import { useDictationStore } from './dictationStore';
import { resolveChatWorkspaceUriSnapshot } from './selectors';
import { useSessionStore } from './sessionStore';
import { useTerminalStore } from './terminalStore';
import { useWorkspaceFilesStore } from './workspaceFilesStore';

const FOREGROUND_BOOTSTRAP_TTL_MS = 25_000;

let lastRegisteredPushToken: string | null = null;
let fcmTokenSub: { remove(): void } | null = null;

const eventStream = createUserEventStreamController({
  baseRetryMs: 1_000,
  maxRetryMs: 30_000,
  jitter: false,
  subscribe: ({ signal, lastEventId, onEvent, onSseId }) =>
    orchApi.subscribeEvents(onEvent, signal, lastEventId, onSseId),
  onUnauthorized: () => {
    void useAuthStore.getState().handleSessionRevoked();
  },
  onEvent: (ev: UserEventDto) => {
    const session = useSessionStore.getState();

    if (ev.type === 'resync_required') {
      eventStream.resetCursor();
      void bootstrapAppSession(true);
      const activeThreadId = useChatStore.getState().activeThreadId;
      if (activeThreadId) {
        void useChatStore.getState().openThread(activeThreadId, true);
      }
      return;
    }

    if (ev.type === 'thread_created' || ev.type === 'thread_updated') {
      session.upsertThread(ev.thread);
      return;
    }
    if (ev.type === 'thread_deleted') {
      session.removeThread(ev.threadId);
      useChatStore.getState().clearIfActiveThread(ev.threadId);
      return;
    }
    if (ev.type === 'budget_updated') {
      session.setBudget(ev.budget);
      return;
    }
    if (ev.type === 'workspace_deleted') {
      session.removeWorkspaceLocal(ev.workspaceUri);
      const activeWs = resolveChatWorkspaceUriSnapshot();
      if (activeWs === ev.workspaceUri && !useChatStore.getState().activeThreadId) {
        useChatStore.getState().startNewChat(null);
      }
      return;
    }
    if (ev.type === 'workspace_files_changed') {
      useWorkspaceFilesStore
        .getState()
        .applyFilesChanged(ev.workspaceUri, ev.paths, ev.fullRescan);
      return;
    }

    useChatStore.getState().applyStreamEvent(ev);
  },
});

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
  if (!useAuthStore.getState().user) return;
  eventStream.start();
}

export function stopEventStream(): void {
  eventStream.stop();
}

export function resetSessionState(): void {
  stopEventStream();
  eventStream.resetCursor();
  lastRegisteredPushToken = null;
  fcmTokenSub?.remove();
  fcmTokenSub = null;
  void useDictationStore.getState().stop();
  useTerminalStore.getState().disconnect();
  useWorkspaceFilesStore.getState().reset();
  useChatStore.getState().reset();
  useSessionStore.getState().resetSessionData();
}
