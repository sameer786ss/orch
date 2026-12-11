import { useEffect, useState } from "react";
import { useArtifactsStore } from "../../lib/artifacts";
import { IS_WEB } from "../../lib/env";
import { native } from "../../lib/native";
import { IS_MAC, IS_WIN } from "../../lib/utils";
import { useWorkspaceStore } from "../../lib/workspaces";
import { FinderLogo } from "../common/BrandIcons";
import { useFileFinder } from "../panel/FileFinder";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { TrafficSpacer } from "../ui/TrafficSpacer";
import { useShell } from "./shellStore";
import { UpdateBadge } from "./UpdateBadge";

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const controls = native.getWindowControls();

  useEffect(() => {
    if (!controls) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer = 0;
    const sync = () => void controls.isMaximized().then((value) => !disposed && setMaximized(value));
    const scheduleSync = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(sync, 60);
    };
    sync();
    void controls.onResized(scheduleSync).then((fn) => (disposed ? fn() : (unlisten = fn)));
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unlisten?.();
    };
  }, [controls]);

  if (!controls) return null;
  return (
    <div className="winctl">
      <button type="button" className="winctl-btn" aria-label="Minimize" onClick={() => void controls.minimize()}>
        <Codicon name="chrome-minimize" />
      </button>
      <button
        type="button"
        className="winctl-btn"
        aria-label={maximized ? "Restore" : "Maximize"}
        onClick={() => void controls.toggleMaximize()}
      >
        <Codicon name={maximized ? "chrome-restore" : "chrome-maximize"} />
      </button>
      <button type="button" className="winctl-btn" data-kind="close" aria-label="Close" onClick={() => void controls.close()}>
        <Codicon name="chrome-close" />
      </button>
    </div>
  );
}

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
    <IconButton size="sm" label="Browse workspace files" tip="Workspace files (⌘K)" onClick={() => setFinderOpen(true)}>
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
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-side" data-tauri-drag-region>
        <TrafficSpacer />
        {(IS_WEB || !IS_MAC) && (
          <span className="titlebar-brand" data-tauri-drag-region>
            <img src="/icon.png" alt="" className="titlebar-icon" data-tauri-drag-region />
            <span className="titlebar-wordmark">Orch</span>
          </span>
        )}
        {shell && <SidebarToggle />}
      </div>
      <div className="titlebar-center" data-tauri-drag-region>
        {shell && <Title />}
      </div>
      <div className="titlebar-side titlebar-end" data-tauri-drag-region>
        {shell && !IS_WEB && <UpdateBadge />}
        {shell && <QuickFilesButton />}
        {shell && <PanelToggle />}
        {!IS_WEB && IS_WIN && <WindowControls />}
      </div>
    </header>
  );
}
