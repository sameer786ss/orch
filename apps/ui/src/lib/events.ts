import type { UserEventDto } from "@orch/api-client";
import { useEffect } from "react";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import { addSentryBreadcrumb, captureSentryError } from "./sentry";
import { useChatStore } from "./store";
import { subscribeUserEvents } from "./transport";

const FILE_INVALIDATE_DEBOUNCE_MS = 500;

export function useCloudEvents() {
  const authStatus = useAuthStore((s) => s.status);

  useEffect(() => {
    if (authStatus !== "signedIn") return;

    const ac = new AbortController();
    let lastEventId: string | undefined;
    let consecutiveFailures = 0;
    const pendingInvalidations = new Map<string, ReturnType<typeof setTimeout>>();

    const unsubOpenThread = runtime.onOpenThread((threadId) => {
      void useChatStore.getState().selectThread(threadId);
    });

    const scheduleFilesInvalidation = (workspaceUri: string) => {
      const existing = pendingInvalidations.get(workspaceUri);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        pendingInvalidations.delete(workspaceUri);
        void queryClient.invalidateQueries({ queryKey: ["files", workspaceUri] });
      }, FILE_INVALIDATE_DEBOUNCE_MS);
      pendingInvalidations.set(workspaceUri, timer);
    };

    const handleEvent = (ev: UserEventDto) => {
      consecutiveFailures = 0;
      if (ev.seq > 0) {
        lastEventId = String(ev.seq);
      }

      if (ev.type === "budget_updated") {
        queryClient.setQueryData(queryKeys.budget, ev.budget);
        return;
      }

      if (ev.type === "workspace_files_changed") {
        useArtifactsStore.getState().filesWritten(ev.paths);
        scheduleFilesInvalidation(ev.workspaceUri);
        return;
      }

      if (ev.type === "resync_required") {
        addSentryBreadcrumb(
          "sse.user_events",
          "User event stream requested full resync",
          { target: runtime.target },
          "warning",
        );
        lastEventId = undefined;
        void queryClient.invalidateQueries({ queryKey: queryKeys.threads });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget });
        void useChatStore.getState().refreshCurrentThread();
        return;
      }

      if (ev.type === "heartbeat") return;

      useChatStore.getState().applyStreamEvent(ev);
    };

    const runLoop = async () => {
      while (!ac.signal.aborted) {
        try {
          await subscribeUserEvents(handleEvent, ac.signal, lastEventId);
          consecutiveFailures = 0;
        } catch (err) {
          if (ac.signal.aborted) break;
          consecutiveFailures += 1;
          addSentryBreadcrumb(
            "sse.user_events",
            "User event stream disconnected",
            { target: runtime.target, attempt: consecutiveFailures },
            "warning",
          );
          if (consecutiveFailures === 1 || consecutiveFailures % 5 === 0) {
            captureSentryError(err, {
              area: "sse",
              action: "user_events_stream",
              level: consecutiveFailures >= 5 ? "error" : "warning",
              extra: { target: runtime.target, consecutiveFailures },
            });
          }
        }
        if (ac.signal.aborted) break;
        await new Promise((r) => setTimeout(r, 2500));
      }
    };

    void runLoop();

    return () => {
      ac.abort();
      unsubOpenThread();
      for (const timer of pendingInvalidations.values()) {
        clearTimeout(timer);
      }
      pendingInvalidations.clear();
    };
  }, [authStatus]);
}
