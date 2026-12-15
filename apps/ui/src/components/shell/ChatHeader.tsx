import { useArtifactsStore } from "../../lib/artifacts";
import { useCurrentWorkspace, useThreadsQuery } from "../../lib/projects";
import { useChatStore } from "../../lib/store";
import { ProjectIcon } from "../projects/ProjectMenu";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { useShell } from "./shellStore";

export function ChatHeader() {
  const view = useShell((s) => s.view);
  const setView = useShell((s) => s.setView);
  const { current: project, workspacePath } = useCurrentWorkspace();
  const { data: threads = [] } = useThreadsQuery(workspacePath);
  const currentSessionId = useChatStore((s) => s.currentSessionId);
  const session = threads.find((x) => x.id === currentSessionId)?.title;
  const hasMessages = useChatStore((s) => s.messages.length > 0 || s.activeMessage !== null);
  const newChat = useChatStore((s) => s.newChat);
  const openTerminal = useArtifactsStore((s) => s.openTerminal);

  if (view === "chat" && !hasMessages) return null;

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

  return (
    <div className="bar">
      <div className="bar-crumbs">
        <span className="bar-ws">
          {project ? <ProjectIcon project={project} /> : <Codicon name="comment" />}
          <span>{project?.name ?? "General"}</span>
        </span>
        <span className="bar-sep" aria-hidden="true">/</span>
        <span className="bar-title">{session || "Conversation"}</span>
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
