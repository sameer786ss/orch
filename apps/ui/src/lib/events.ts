import { OrchHttpError, type OrchFetchClient, type UserEventDto } from "@orch/api-client";
import { useEffect, useRef } from "react";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import * as Sentry from "@sentry/react";
import { useChatStore } from "./store";
import { cloudApi, errorMessage, subscribeUserEvents, targetForWorkspace } from "./transport";
import { applyWorkspaceDeleted, useWorkspaceSelection } from "./workspaces";

const TREE_INVALIDATE_DEBOUNCE_MS = 500;
const BASE_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;
const STREAM_OUTAGE_REPORT_AFTER = 3;

export function useCloudEvents() {
  const authStatus = useAuthStore((s) => s.status);
  const selectedWorkspaceUri = useWorkspaceSelection((s) => s.selectedWorkspaceUri);
  const activeWorkspace = selectedWorkspaceUri ?? runtime.defaultScratchPath;
  const watchWorkspaceUri =
    targetForWorkspace(activeWorkspace) === "local" ? activeWorkspace : undefined;
  const lastLocalEventIdRef = useRef<string | undefined>(undefined);
  const lastCloudEventIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (authStatus !== "signedIn") {
      lastLocalEventIdRef.current = undefined;
      lastCloudEventIdRef.current = undefined;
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

    const ac = new AbortController();
    const pendingTreeInvalidations = new Map<string, ReturnType<typeof setTimeout>>();

    const invalidateContentQueries = (workspaceUri: string) => {
      void queryClient.invalidateQueries({
        queryKey: ["files", workspaceUri, "content"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["files", workspaceUri, "binary"],
      });
      void queryClient.invalidateQueries({
        queryKey: ["files", workspaceUri, "diff"],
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

    const startStream = (
      target: "local" | "cloud",
      client: OrchFetchClient,
      lastIdRef: { current: string | undefined },
      watchUri?: string,
    ) => {
      let consecutiveFailures = 0;

      const handleEvent = (ev: UserEventDto) => {
        consecutiveFailures = 0;
        if (ev.seq > 0) {
          lastIdRef.current = String(ev.seq);
        }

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
            data: { target },
            level: "warning",
          });
          lastIdRef.current = undefined;
          void queryClient.invalidateQueries({ queryKey: queryKeys.bootstrap });
          void queryClient.invalidateQueries({ queryKey: queryKeys.threads });
          void queryClient.invalidateQueries({ queryKey: queryKeys.budget });
          void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
          void queryClient.invalidateQueries({ queryKey: queryKeys.connectors });
          void queryClient.invalidateQueries({ queryKey: queryKeys.policies() });
          void queryClient.invalidateQueries({ queryKey: ["files"] });
          void useChatStore.getState().refreshCurrentThread();
          return;
        }

        useChatStore.getState().applyStreamEvent(ev);
      };

      const runLoop = async () => {
        while (!ac.signal.aborted) {
          try {
            await subscribeUserEvents(
              client,
              handleEvent,
              ac.signal,
              lastIdRef.current,
              watchUri,
            );
            consecutiveFailures = 0;
          } catch (err) {
            if (ac.signal.aborted) break;
            if (err instanceof OrchHttpError && err.status === 401) {
              if (target === "local" || !runtime.supportsLocal) {
                useAuthStore.getState().handleSessionRevoked();
                break;
              }
            }
            consecutiveFailures += 1;
            Sentry.addBreadcrumb({
              category: "sse.user_events",
              message: "User event stream disconnected",
              data: { target, attempt: consecutiveFailures },
              level: "warning",
            });
            if (consecutiveFailures === STREAM_OUTAGE_REPORT_AFTER) {
              Sentry.captureMessage("User event stream is down", {
                level: "error",
                tags: { area: "sse", action: "user_events_stream" },
                extra: {
                  target,
                  consecutiveFailures,
                  cause: errorMessage(err),
                },
              });
            }
          }
          if (ac.signal.aborted) break;
          const backoff = Math.min(
            MAX_RETRY_MS,
            BASE_RETRY_MS * Math.pow(2, Math.max(0, consecutiveFailures - 1)),
          );
          const delayMs =
            consecutiveFailures === 0 ? BASE_RETRY_MS : backoff * (0.75 + Math.random() * 0.5);
          await new Promise((r) => setTimeout(r, delayMs));
        }
      };

      void runLoop();
    };

    if (runtime.localApi) {
      startStream("local", runtime.localApi, lastLocalEventIdRef, watchWorkspaceUri);
    }
    startStream("cloud", cloudApi, lastCloudEventIdRef);

    return () => {
      ac.abort();
      for (const timer of pendingTreeInvalidations.values()) {
        clearTimeout(timer);
      }
      pendingTreeInvalidations.clear();
    };
  }, [authStatus, watchWorkspaceUri]);
}
