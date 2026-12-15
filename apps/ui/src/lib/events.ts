import type { UserEventDto } from "@orch/api-client";
import { useEffect } from "react";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { useCurrentWorkspace } from "./projects";
import { queryClient, queryKeys } from "./queryClient";
import { runtime } from "./runtime";
import { addSentryBreadcrumb, captureSentryError } from "./sentry";
import { subscribeUserEvents } from "./transport";

export function useCloudEvents() {
  const authStatus = useAuthStore((s) => s.status);
  const { workspacePath } = useCurrentWorkspace();

  useEffect(() => {
    if (authStatus !== "signedIn") return;

    const ac = new AbortController();
    let lastEventId: string | undefined;
    let consecutiveFailures = 0;

    const handleEvent = (ev: UserEventDto) => {
      consecutiveFailures = 0;
      if (ev.seq > 0) {
        lastEventId = String(ev.seq);
      }
      if (ev.type === "budget_updated") {
        queryClient.setQueryData(queryKeys.budget, ev.budget);
      } else if (ev.type === "workspace_files_changed") {
        for (const p of ev.paths) {
          useArtifactsStore.getState().fileWritten(p, ev.workspaceUri);
        }
        void queryClient.invalidateQueries({ queryKey: ["files", ev.workspaceUri] });
      } else if (ev.type === "resync_required") {
        addSentryBreadcrumb("sse.user_events", "User event stream requested full resync", {
          target: runtime.target,
        }, "warning");
        lastEventId = undefined;
        void queryClient.invalidateQueries({ queryKey: ["threads"] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget });
      }
    };

    const runLoop = async () => {
      while (!ac.signal.aborted) {
        try {
          await subscribeUserEvents(workspacePath, handleEvent, ac.signal, lastEventId);
          consecutiveFailures = 0;
        } catch (err) {
          if (ac.signal.aborted) break;
          consecutiveFailures += 1;
          addSentryBreadcrumb("sse.user_events", "User event stream disconnected", {
            target: runtime.target,
            attempt: consecutiveFailures,
          }, "warning");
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
    };
  }, [authStatus, workspacePath]);
}
