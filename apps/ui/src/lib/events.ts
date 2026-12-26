import { createUserEventStreamController, type UserEventDto } from "@orch/api-client";
import { useEffect } from "react";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import * as Sentry from "@sentry/react";
import { useChatStore } from "./store";
import { errorMessage, subscribeUserEvents } from "./transport";
import { applyWorkspaceDeleted, useWorkspaceSelection } from "./workspaces";

const TREE_INVALIDATE_DEBOUNCE_MS = 500;
const BASE_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;
const STREAM_OUTAGE_REPORT_AFTER = 3;

export function useCloudEvents() {
  const authStatus = useAuthStore((s) => s.status);
  const selectedWorkspaceUri = useWorkspaceSelection((s) => s.selectedWorkspaceUri);
  const watchWorkspaceUri =
    runtime.target === "local" ? (selectedWorkspaceUri ?? runtime.defaultScratchPath) : undefined;

  useEffect(() => {
    if (authStatus !== "signedIn") {
      return;
    }

    const initialThreadId = runtime.navigation.consumeInitialThreadId();
    if (initialThreadId) {
      void useChatStore.getState().selectThread(initialThreadId);
    }

    return runtime.onOpenThread((threadId) => {
      void useChatStore.getState().selectThread(threadId);
    });
  }, [authStatus]);

  useEffect(() => {
    if (authStatus !== "signedIn") return;

    const pendingTreeInvalidations = new Map<string, ReturnType<typeof setTimeout>>();

    const invalidateContentQueries = (workspaceUri: string) => {
      void queryClient.invalidateQueries({
        queryKey: ["files", workspaceUri, "content"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["files", workspaceUri, "binary"],
      });
    };

    const scheduleTreeInvalidation = (workspaceUri: string) => {
      const existing = pendingTreeInvalidations.get(workspaceUri);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        pendingTreeInvalidations.delete(workspaceUri);
        void queryClient.invalidateQueries({ queryKey: queryKeys.fileIndex(workspaceUri) });
        void queryClient.invalidateQueries({ queryKey: ["files", workspaceUri, "dir"] });
      }, TREE_INVALIDATE_DEBOUNCE_MS);
      pendingTreeInvalidations.set(workspaceUri, timer);
    };

    const stream = createUserEventStreamController({
      baseRetryMs: BASE_RETRY_MS,
      maxRetryMs: MAX_RETRY_MS,
      jitter: true,
      subscribe: ({ signal, lastEventId, onEvent, onSseId }) =>
        subscribeUserEvents(onEvent, signal, lastEventId, watchWorkspaceUri, onSseId),
      onUnauthorized: () => {
        useAuthStore.getState().handleSessionRevoked();
      },
      onDisconnect: (consecutiveFailures, err) => {
        Sentry.addBreadcrumb({
          category: "sse.user_events",
          message: "User event stream disconnected",
          data: { target: runtime.target, attempt: consecutiveFailures },
          level: "warning",
        });
        if (consecutiveFailures === STREAM_OUTAGE_REPORT_AFTER) {
          Sentry.captureMessage("User event stream is down", {
            level: "error",
            tags: { area: "sse", action: "user_events_stream" },
            extra: {
              target: runtime.target,
              consecutiveFailures,
              cause: errorMessage(err),
            },
          });
        }
      },
      onEvent: (ev: UserEventDto) => {
        if (ev.type === "budget_updated") {
          queryClient.setQueryData(queryKeys.budget, ev.budget);
          return;
        }

        if (ev.type === "workspace_files_changed") {
          invalidateContentQueries(ev.workspaceUri);
          useArtifactsStore.getState().filesWritten(ev.paths);
          scheduleTreeInvalidation(ev.workspaceUri);
          return;
        }

        if (ev.type === "workspace_deleted") {
          applyWorkspaceDeleted(ev.workspaceUri);
          const chatState = useChatStore.getState();
          if (chatState.thread?.workspaceUri === ev.workspaceUri) {
            chatState.newChat();
          }
          return;
        }

        if (ev.type === "resync_required") {
          Sentry.addBreadcrumb({
            category: "sse.user_events",
            message: "User event stream requested full resync",
            data: { target: runtime.target },
            level: "warning",
          });
          stream.resetCursor();
          void queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap });
          void queryClient.invalidateQueries({ queryKey: queryKeys.threads });
          void queryClient.invalidateQueries({ queryKey: queryKeys.budget });
          void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
          void queryClient.invalidateQueries({ queryKey: queryKeys.connectors });
          void queryClient.invalidateQueries({ queryKey: queryKeys.policies });
          void queryClient.invalidateQueries({ queryKey: ["files"] });
          void useChatStore.getState().refreshCurrentThread();
          return;
        }

        useChatStore.getState().applyStreamEvent(ev);
      },
    });

    stream.start();

    return () => {
      stream.stop();
      for (const timer of pendingTreeInvalidations.values()) {
        clearTimeout(timer);
      }
      pendingTreeInvalidations.clear();
    };
  }, [authStatus, watchWorkspaceUri]);
}
