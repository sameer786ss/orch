import { useEffect } from "react";
import type { UserEvent } from "@orch/api-client";
import { useArtifactsStore } from "./artifacts";
import { useConnectorsStore } from "./connectors";
import { IS_WEB } from "./env";
import { native } from "./native";
import { addSentryBreadcrumb } from "./sentry";
import { useChatStore } from "./store";
import { openSseStream } from "./transport";
import { useWorkspaceStore } from "./workspaces";

export function useCloudEvents() {
  useEffect(() => {
    let active = true;
    const unsubs: Array<() => void> = [];

    const handleUserEvent = (payload: UserEvent) => {
      if (!active) return;
      switch (payload.type) {
        case "projectsChanged":
          void useWorkspaceStore.getState().refreshProjects();
          break;
        case "budgetChanged":
          void useChatStore.getState().refreshBudget();
          break;
        case "sessionChanged":
        case "sessionDeleted":
          useChatStore.getState().handleCloudEvent(payload);
          break;
        case "resyncRequired":
          addSentryBreadcrumb("sse.user_events", "User event stream requested resync", undefined, "warning");
          void useWorkspaceStore.getState().refreshProjects();
          void useConnectorsStore.getState().refresh();
          void useChatStore.getState().handleResyncRequired();
          break;
        case "heartbeat":
          break;
      }
    };

    unsubs.push(
      openSseStream({
        target: "cloud",
        path: "/cloud/events",
        streamKey: "user-events-cloud",
        onEvent: (_name, data) => handleUserEvent(data as UserEvent),
      }),
    );

    if (!IS_WEB) {
      unsubs.push(
        openSseStream({
          target: "local",
          path: "/cloud/events",
          streamKey: "user-events-local",
          onEvent: (_name, data) => handleUserEvent(data as UserEvent),
        }),
      );
      void native
        .onWorkspaceFilesChanged(() => {
          if (active) useArtifactsStore.getState().bumpTreeVersion();
        })
        .then((fn) => {
          if (active) unsubs.push(fn);
          else fn();
        });
    }

    void native
      .onConnectorChanged((payload) => {
        if (!active) return;
        if (payload?.error) useConnectorsStore.getState().setError(payload.error);
        void useConnectorsStore.getState().refresh();
      })
      .then((fn) => {
        if (active) unsubs.push(fn);
        else fn();
      });

    return () => {
      active = false;
      for (const fn of unsubs) fn();
    };
  }, []);
}
