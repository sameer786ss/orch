import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import type { UserEvent } from "./generated";
import { useConnectorsStore } from "./connectors";
import { useGithubStore } from "./github";
import { useChatStore } from "./store";
import { useWorkspaceStore } from "./workspace";

export function useCloudEvents() {
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    void listen<UserEvent>("cloud-event", (ev) => {
      if (!active) return;
      const payload = ev.payload;
      switch (payload.type) {
        case "projectsChanged":
          void useWorkspaceStore.getState().syncCloudProjects().catch(() => undefined);
          break;
        case "githubChanged":
          void useGithubStore.getState().finishConnect(null);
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
          void useGithubStore.getState().refresh();
          void useConnectorsStore.getState().refresh();
          void useChatStore.getState().handleResyncRequired();
          break;
        case "heartbeat":
          break;
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
}
