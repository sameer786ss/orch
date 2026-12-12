import type { UserEventDto } from "@orch/api-client";
import { useEffect } from "react";
import { useArtifactsStore } from "./artifacts";
import { useAuthStore } from "./auth";
import { useChatStore } from "./store";
import { subscribeUserEvents } from "./transport";
import { useWorkspaceStore } from "./workspaces";

export function useCloudEvents() {
  const authStatus = useAuthStore((s) => s.status);
  const workspacePath = useWorkspaceStore((s) => s.activePath());
  const target = useWorkspaceStore((s) => s.activeTarget());

  useEffect(() => {
    if (authStatus !== "signedIn") return;

    const ac = new AbortController();
    let lastEventId: string | undefined;

    const handleEvent = (ev: UserEventDto) => {
      if (ev.seq > 0) {
        lastEventId = String(ev.seq);
      }
      if (ev.type === "session_updated") {
        useChatStore.getState().applySessionSummary(ev.session);
      } else if (ev.type === "session_deleted") {
        useChatStore.getState().removeSessionFromList(ev.sessionId);
      } else if (ev.type === "budget_updated") {
        useChatStore.getState().applyBudgetDto(ev.budget);
      } else if (ev.type === "workspace_files_changed") {
        for (const p of ev.paths) {
          useArtifactsStore.getState().fileWritten(p);
        }
      } else if (ev.type === "resync_required") {
        lastEventId = undefined;
        void useChatStore.getState().refreshSessions();
      }
    };

    const runLoop = async () => {
      while (!ac.signal.aborted) {
        try {
          await subscribeUserEvents(target, workspacePath, handleEvent, ac.signal, lastEventId);
        } catch {
          // reconnect backoff
        }
        if (ac.signal.aborted) break;
        await new Promise((r) => setTimeout(r, 2500));
      }
    };

    void runLoop();

    return () => {
      ac.abort();
    };
  }, [authStatus, workspacePath, target]);
}
