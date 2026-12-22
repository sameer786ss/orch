import { OrchHttpError, streamUserEvents, type UserEventDto } from "@orch/api-client";
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useAuthStore } from "../auth/authStore";
import { useChatStore } from "../state/chatStore";
import { queryClient, queryKeys } from "../state/queryClient";
import { applyWorkspaceDeleted } from "../state/workspaceStore";
import { addSentryBreadcrumb, captureSentryError, captureSentryMessage } from "../telemetry/sentry";
import { api } from "./client";

const TREE_INVALIDATE_DEBOUNCE_MS = 500;
const BASE_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;
const STREAM_OUTAGE_REPORT_AFTER = 3;

export function useCloudEvents(isForeground: boolean): void {
  const authStatus = useAuthStore((s) => s.status);
  const lastEventIdRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (authStatus !== "signedIn") {
      lastEventIdRef.current = undefined;
      return;
    }
    if (!isForeground) return;

    const ac = new AbortController();
    let consecutiveFailures = 0;
    const pendingTreeInvalidations = new Map<string, ReturnType<typeof setTimeout>>();

    const invalidateContentQueries = (workspaceUri: string) => {
      void queryClient.invalidateQueries({
        queryKey: ["files", workspaceUri, "content"],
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

    const handleEvent = (ev: UserEventDto) => {
      consecutiveFailures = 0;
      if (ev.seq > 0) {
        lastEventIdRef.current = String(ev.seq);
      }

      if (ev.type === "budget_updated") {
        queryClient.setQueryData(queryKeys.budget, ev.budget);
        return;
      }

      if (ev.type === "workspace_files_changed") {
        invalidateContentQueries(ev.workspaceUri);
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
        addSentryBreadcrumb("sse.user_events", "User event stream requested full resync", {}, "warning");
        lastEventIdRef.current = undefined;
        void queryClient.invalidateQueries({ queryKey: queryKeys.threads });
        void queryClient.invalidateQueries({ queryKey: queryKeys.budget });
        void queryClient.invalidateQueries({ queryKey: queryKeys.workspaces });
        void queryClient.invalidateQueries({ queryKey: queryKeys.connectors });
        void queryClient.invalidateQueries({ queryKey: ["files"] });
        void useChatStore.getState().refreshCurrentThread();
        return;
      }

      useChatStore.getState().applyStreamEvent(ev);
    };

    const runLoop = async () => {
      while (!ac.signal.aborted && AppState.currentState === "active") {
        try {
          const stream = await streamUserEvents(api, {
            lastEventId: lastEventIdRef.current,
            signal: ac.signal,
          });
          for await (const ev of stream) {
            if (ac.signal.aborted) break;
            handleEvent(ev);
          }
        } catch (err) {
          if (ac.signal.aborted) break;
          if (err instanceof OrchHttpError && err.status === 401) {
            void useAuthStore.getState().signOut("Session expired. Please sign in again.");
            break;
          }
          consecutiveFailures += 1;
          addSentryBreadcrumb(
            "sse.user_events",
            "User event stream error",
            { consecutiveFailures },
            "warning",
          );
          if (consecutiveFailures === STREAM_OUTAGE_REPORT_AFTER) {
            captureSentryMessage("User event stream repeated failures", {
              area: "sse",
              action: "user_events",
              level: "error",
              extra: { consecutiveFailures },
            });
            captureSentryError(err, { area: "sse", action: "user_events" });
          }
          const delayMs =
            Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** Math.min(consecutiveFailures - 1, 4)) +
            Math.floor(Math.random() * 500);
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, delayMs);
            ac.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(t);
                resolve();
              },
              { once: true },
            );
          });
        }
      }
    };

    void runLoop();

    return () => {
      ac.abort();
      for (const timer of pendingTreeInvalidations.values()) {
        clearTimeout(timer);
      }
      pendingTreeInvalidations.clear();
    };
  }, [authStatus, isForeground]);
}
