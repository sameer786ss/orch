import { useEffect } from "react";
import { platform } from "./platform";
import { useConnectorsStore } from "./connectors";
import { useChatStore } from "./store";
import { useWorkspaceStore } from "./workspace";

export function useCloudEvents() {
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    void platform
      .onEvent("cloud-event", (payload) => {
        if (!active) return;
        switch (payload.type) {
          case "projectsChanged":
            void useWorkspaceStore.getState().syncCloudProjects().catch(() => undefined);
            break;
          case "budgetChanged":
            void useChatStore.getState().refreshBudget();
            break;
          case "sessionChanged":
          case "sessionDeleted":
            useChatStore.getState().handleCloudEvent(payload);
            break;
          case "resyncRequired":
            void useWorkspaceStore.getState().syncCloudProjects().catch(() => undefined);
            void useConnectorsStore.getState().refresh();
            void useChatStore.getState().handleResyncRequired();
            break;
          case "heartbeat":
            break;
        }
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
}

