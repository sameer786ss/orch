import { useArtifactsStore } from "../../lib/artifacts";
import { isRunActive, useChatStore } from "../../lib/store";
import { useCurrentWorkspace } from "../../lib/workspaces";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { ShimmerText } from "../ui/Shimmer";
import { useShell } from "./shellStore";

export function ChatHeader() {
  const view = useShell((s) => s.view);
  const setView = useShell((s) => s.setView);
  const { label: workspaceLabel, isDefault } = useCurrentWorkspace();
  const thread = useChatStore((s) => s.thread);
  const activeRun = useChatStore((s) => s.activeRun);
  const hasBlocks = useChatStore(
    (s) => s.blocks.length > 0 || s.pendingInteractions.length > 0 || s.currentThreadId !== null,
  );
  const newChat = useChatStore((s) => s.newChat);
  const openTerminal = useArtifactsStore((s) => s.openTerminal);

  if (view === "chat" && !hasBlocks) return null;

  if (view === "integrations") {
    return (
      <div className="bar">
        <div className="bar-crumbs">
          <IconButton size="sm" label="Back to workspace" tip="Back to workspace" onClick={() => setView("chat")}>
            <Codicon name="chevron-left" />
          </IconButton>
          <span className="bar-ws">
            <Codicon name="extensions" />
            <span>Workspace</span>
          </span>
          <span className="bar-sep" aria-hidden="true">/</span>
          <span className="bar-title">Integrations</span>
        </div>
      </div>
    );
  }

  const running = isRunActive(activeRun);
  const title = thread?.title || "New conversation";
  const wsTitle = thread?.workspaceLabel ?? workspaceLabel;

  return (
    <div className="bar">
      <div className="bar-crumbs">
        <span className="bar-ws">
          <Codicon name={isDefault ? "folder" : "folder-opened"} />
          <span>{wsTitle}</span>
        </span>
        <span className="bar-sep" aria-hidden="true">/</span>
        <span className="bar-title">
          {running ? <ShimmerText>{title}</ShimmerText> : title}
        </span>
      </div>
      <div className="bar-actions">
        <IconButton size="sm" label="Open terminal" tip="Open terminal" onClick={openTerminal}>
          <Codicon name="terminal" />
        </IconButton>
        <IconButton size="sm" label="New conversation" tip="New conversation" onClick={newChat}>
          <Codicon name="add" />
        </IconButton>
      </div>
    </div>
  );
}
