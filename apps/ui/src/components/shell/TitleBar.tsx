import { useArtifactsStore } from "../../lib/artifacts";
import { runtime } from "../../lib/runtime";
import { isRunActive, useChatStore } from "../../lib/store";
import { isDefaultWorkspace, useCurrentWorkspace } from "../../lib/workspaces";
import { FinderLogo } from "../common/BrandIcons";
import { useFileFinder } from "../panel/FileFinder";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { ShimmerText } from "../ui/Shimmer";
import { useShell } from "./shellStore";
import { UpdateBadge } from "./UpdateBadge";

function Title() {
  const view = useShell((s) => s.view);
  const { label: workspaceLabel, isDefault } = useCurrentWorkspace();
  const thread = useChatStore((s) => s.thread);
  const activeRun = useChatStore((s) => s.activeRun);
  const hasConversation = useChatStore(
    (s) => s.blocks.length > 0 || s.pendingInteractions.length > 0 || s.currentThreadId !== null,
  );

  if (view === "integrations") {
    return (
      <div className="titlebar-crumbs">
        <span className="titlebar-ws">
          <Codicon name="extensions" />
          <span className="truncate">Workspace</span>
        </span>
        <span className="titlebar-sep" aria-hidden="true">/</span>
        <span className="titlebar-title">Integrations</span>
      </div>
    );
  }

  if (!hasConversation) {
    return (
      <div className="titlebar-crumbs" title={workspaceLabel}>
        <span className="titlebar-ws">
          <Codicon name={isDefault ? "folder" : "folder-opened"} />
          <span className="truncate">{workspaceLabel}</span>
        </span>
      </div>
    );
  }

  const running = isRunActive(activeRun);
  const title = thread?.title || "New conversation";
  const wsTitle = thread?.workspaceLabel ?? workspaceLabel;
  const threadIsDefault = isDefaultWorkspace(thread?.workspaceUri);

  return (
    <div className="titlebar-crumbs" title={`${wsTitle} / ${title}`}>
      <span className="titlebar-ws">
        <Codicon name={threadIsDefault ? "folder" : "folder-opened"} />
        <span className="truncate">{wsTitle}</span>
      </span>
      <span className="titlebar-sep" aria-hidden="true">/</span>
      <span className="titlebar-title">
        {running ? <ShimmerText>{title}</ShimmerText> : title}
      </span>
    </div>
  );
}

function SidebarToggle() {
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const toggleSidebar = useShell((s) => s.toggleSidebar);
  return (
    <IconButton size="sm" label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} onClick={toggleSidebar}>
      <Codicon name={sidebarOpen ? "layout-sidebar-left" : "layout-sidebar-left-off"} />
    </IconButton>
  );
}

function QuickFilesButton() {
  const view = useShell((s) => s.view);
  const setFinderOpen = useFileFinder((s) => s.setOpen);
  if (view !== "chat") return null;
  return (
    <IconButton
      size="sm"
      label="Browse workspace files"
      tip={`Workspace files (${runtime.isMac ? "⌘K" : "Ctrl+K"})`}
      onClick={() => setFinderOpen(true)}
    >
      <FinderLogo />
    </IconButton>
  );
}

function PanelToggle() {
  const view = useShell((s) => s.view);
  const panelOpen = useArtifactsStore((s) => s.panelOpen);
  const setPanelOpen = useArtifactsStore((s) => s.setPanelOpen);
  if (view !== "chat") return null;
  return (
    <IconButton
      size="sm"
      label={panelOpen ? "Hide panel" : "Show panel"}
      tip={panelOpen ? "Hide files & terminal" : "Open files & terminal"}
      active={panelOpen}
      onClick={() => setPanelOpen(!panelOpen)}
    >
      <Codicon name={panelOpen ? "layout-sidebar-right" : "layout-sidebar-right-off"} />
    </IconButton>
  );
}

export function TitleBar({ shell = false }: { shell?: boolean }) {
  return (
    <header className="titlebar">
      <div className="titlebar-side">
        {runtime.showTrafficSpacer && <div className="traffic" />}
        {runtime.showWindowBrand && (
          <span className="titlebar-brand">
            <img src="/icon.png" alt="" className="titlebar-icon" />
            <span className="titlebar-wordmark">Orch</span>
          </span>
        )}
        {shell && <SidebarToggle />}
      </div>
      <div className="titlebar-center">
        {shell && <Title />}
      </div>
      <div className="titlebar-side titlebar-end">
        {shell && runtime.supportsUpdater && <UpdateBadge />}
        {shell && <QuickFilesButton />}
        {shell && <PanelToggle />}
      </div>
    </header>
  );
}
