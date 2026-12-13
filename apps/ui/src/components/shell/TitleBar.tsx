import { useArtifactsStore } from "../../lib/artifacts";
import { runtime } from "../../lib/runtime";
import { IS_MAC } from "../../lib/utils";
import { useWorkspaceStore } from "../../lib/workspaces";
import { FinderLogo } from "../common/BrandIcons";
import { useFileFinder } from "../panel/FileFinder";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { TrafficSpacer } from "../ui/TrafficSpacer";
import { useShell } from "./shellStore";
import { UpdateBadge } from "./UpdateBadge";

function Title() {
  const project = useWorkspaceStore((s) => s.current?.name);
  return <div className="titlebar-title">{project ?? "General Workspace"}</div>;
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
      tip={`Workspace files (${IS_MAC ? "⌘K" : "Ctrl+K"})`}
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
        <TrafficSpacer />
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
