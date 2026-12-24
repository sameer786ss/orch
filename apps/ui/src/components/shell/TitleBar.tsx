import { useArtifactsStore } from "../../lib/artifacts";
import { runtime } from "../../lib/runtime";
import { isRunActive, selectIsHome, useChatStore } from "../../lib/store";
import { useCurrentWorkspace } from "../../lib/workspaces";
import { IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Orbit, ShimmerText } from "../ui/Shimmer";
import { MOD, useDeleteThread, usePalette, useShell } from "./shellStore";
import { UpdateBadge } from "./UpdateBadge";

function Status() {
  const running = useChatStore((s) => isRunActive(s.activeRun));
  const needs = useChatStore((s) => s.pendingInteractions.length > 0);
  if (needs) return <span className="pill" data-tone="needs"><Icon name="alert" />Needs you</span>;
  if (running) return <span className="pill" data-tone="run"><Orbit />Running</span>;
  return null;
}

function Crumb() {
  const view = useShell((s) => s.view);
  const isHome = useChatStore(selectIsHome);
  const thread = useChatStore((s) => s.thread);
  const threadId = useChatStore((s) => s.currentThreadId);
  const running = useChatStore((s) => isRunActive(s.activeRun));
  const requestDelete = useDeleteThread((s) => s.request);
  const { label } = useCurrentWorkspace();

  if (view === "integrations") return <span className="crumb-title" data-tauri-drag-region="">Integrations</span>;
  if (isHome) return <span className="crumb-title" data-tauri-drag-region="">New thread</span>;
  const title = thread?.title || "New conversation";

  return (
    <>
      <span className="crumb-ws" data-tauri-drag-region="">
        <Icon name={runtime.target === "cloud" ? "cloud" : "folder"} />
        <span className="truncate" data-tauri-drag-region="">{thread?.workspaceLabel ?? label}</span>
      </span>
      <span className="crumb-sep" data-tauri-drag-region="">/</span>
      <Menu>
        <MenuTrigger asChild>
          <button type="button" className="crumb-title" disabled={!threadId}>
            <span className="truncate">{running ? <ShimmerText>{title}</ShimmerText> : title}</span>
            <Icon name="chev-d" className="chevron" />
          </button>
        </MenuTrigger>
        <MenuContent align="start">
          <MenuItem data-danger="" onSelect={() => threadId && requestDelete(threadId)}>
            <Icon name="trash" />
            <span className="row-label">Delete thread…</span>
          </MenuItem>
        </MenuContent>
      </Menu>
      <Status />
    </>
  );
}

function StageControls() {
  const view = useShell((s) => s.view);
  const panelOpen = useArtifactsStore((s) => s.panelOpen);
  const setPanelOpen = useArtifactsStore((s) => s.setPanelOpen);
  return (
    <div className="titlebar-main" data-tauri-drag-region="">
      <Crumb />
      <span className="grow" data-tauri-drag-region="" />
      {runtime.supportsUpdater && <UpdateBadge />}
      {view === "chat" && (
        <IconButton size="sm" label={panelOpen ? "Hide workbench" : "Show workbench"} active={panelOpen} onClick={() => setPanelOpen(!panelOpen)}>
          <Icon name="panel" />
        </IconButton>
      )}
    </div>
  );
}

function WindowControls() {
  const controls = runtime.windowControls;
  if (!controls) return null;
  return (
    <div className="win-controls" aria-label="Window controls">
      <button
        type="button"
        className="win-btn"
        aria-label="Minimize"
        onClick={() => void controls.minimize()}
      >
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <path d="M1 5h8" stroke="currentColor" strokeWidth="1.1" />
        </svg>
      </button>
      <button
        type="button"
        className="win-btn"
        aria-label="Maximize"
        onClick={() => void controls.toggleMaximize()}
      >
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <rect x="1.5" y="1.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1.1" />
        </svg>
      </button>
      <button
        type="button"
        className="win-btn win-btn-close"
        aria-label="Close"
        onClick={() => void controls.close()}
      >
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <path d="M1.5 1.5l7 7m0-7l-7 7" stroke="currentColor" strokeWidth="1.1" />
        </svg>
      </button>
    </div>
  );
}

export function TitleBar({ shell = false }: { shell?: boolean }) {
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const toggleSidebar = useShell((s) => s.toggleSidebar);
  const showPalette = usePalette((s) => s.show);
  return (
    <header className="titlebar" data-tauri-drag-region="" data-side={(shell && sidebarOpen) || undefined}>
      <div className="titlebar-side" data-tauri-drag-region="">
        {runtime.showTrafficSpacer && <div className="traffic" data-tauri-drag-region="" />}
        {runtime.showWindowBrand && (
          <span className="titlebar-brand" data-tauri-drag-region="">
            <img src="/icon.png" alt="" />
            <span>Orch</span>
          </span>
        )}
        {shell && (
          <>
            <span className="grow" data-tauri-drag-region="" />
            <IconButton size="sm" label="Search" tip={`Search threads, files and commands (${MOD}K)`} onClick={() => showPalette("all")}>
              <Icon name="search" />
            </IconButton>
            <IconButton size="sm" label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} onClick={toggleSidebar}>
              <Icon name="sidebar" />
            </IconButton>
          </>
        )}
      </div>
      {shell ? <StageControls /> : <span className="grow" data-tauri-drag-region="" />}
      <WindowControls />
    </header>
  );
}
