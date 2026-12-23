import { useState } from "react";
import { useArtifactsStore } from "../../lib/artifacts";
import { runtime } from "../../lib/runtime";
import { isRunActive, useChatStore } from "../../lib/store";
import { errorMessage } from "../../lib/transport";
import { useCurrentWorkspace } from "../../lib/workspaces";
import { IconButton } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Orbit, ShimmerText } from "../ui/Shimmer";
import { Tooltip } from "../ui/Tooltip";
import { MOD, usePalette } from "./CommandPalette";
import { useShell, type Density } from "./shellStore";
import { UpdateBadge } from "./UpdateBadge";

const DENSITIES: { id: Density; label: string; tip: string }[] = [
  { id: "summary", label: "Summary", tip: "Results only" },
  { id: "normal", label: "Normal", tip: "Steps collapse when done" },
  { id: "verbose", label: "Verbose", tip: "Every step and output" },
];

const useHasConversation = () =>
  useChatStore((s) => s.blocks.length > 0 || s.pendingInteractions.length > 0 || s.currentThreadId !== null);

function Status() {
  const running = useChatStore((s) => isRunActive(s.activeRun));
  const needs = useChatStore((s) => s.pendingInteractions.length > 0);
  if (needs) return <span className="pill" data-tone="needs"><Icon name="alert" />Needs you</span>;
  if (running) return <span className="pill" data-tone="run"><Orbit />Running</span>;
  return null;
}

function Crumb() {
  const view = useShell((s) => s.view);
  const hasConversation = useHasConversation();
  const thread = useChatStore((s) => s.thread);
  const threadId = useChatStore((s) => s.currentThreadId);
  const running = useChatStore((s) => isRunActive(s.activeRun));
  const deleteThread = useChatStore((s) => s.deleteThread);
  const { label } = useCurrentWorkspace();
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (view === "integrations") return <span className="crumb-title">Integrations</span>;
  if (!hasConversation) return <span className="crumb-title">New thread</span>;
  const title = thread?.title || "New conversation";

  return (
    <>
      <span className="crumb-ws">
        <Icon name={runtime.target === "cloud" ? "cloud" : "folder"} />
        <span className="truncate">{thread?.workspaceLabel ?? label}</span>
      </span>
      <span className="crumb-sep">/</span>
      <Menu>
        <MenuTrigger asChild>
          <button type="button" className="crumb-title" disabled={!threadId}>
            <span className="truncate">{running ? <ShimmerText>{title}</ShimmerText> : title}</span>
            <Icon name="chev-d" className="chevron" />
          </button>
        </MenuTrigger>
        <MenuContent align="start">
          <MenuItem data-danger="" onSelect={() => setConfirm(true)}>
            <Icon name="trash" />
            <span className="row-label">Delete thread…</span>
          </MenuItem>
        </MenuContent>
      </Menu>
      <Status />
      <ConfirmDialog
        open={confirm}
        onOpenChange={(next) => {
          setConfirm(next);
          if (!next) setError(null);
        }}
        title="Delete thread?"
        description="This permanently deletes this thread and its history. This can't be undone."
        confirmLabel="Delete"
        pending={pending}
        error={error}
        onConfirm={async () => {
          if (!threadId) return;
          setPending(true);
          try {
            await deleteThread(threadId);
            setConfirm(false);
          } catch (e) {
            setError(errorMessage(e));
          } finally {
            setPending(false);
          }
        }}
      />
    </>
  );
}

function DensitySwitch() {
  const density = useShell((s) => s.density);
  const setDensity = useShell((s) => s.setDensity);
  return (
    <div className="seg" role="group" aria-label="Transcript detail">
      {DENSITIES.map((d) => (
        <Tooltip key={d.id} content={d.tip} side="bottom">
          <button type="button" aria-pressed={density === d.id} onClick={() => setDensity(d.id)}>
            {d.label}
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

function StageControls() {
  const view = useShell((s) => s.view);
  const hasConversation = useHasConversation();
  const panelOpen = useArtifactsStore((s) => s.panelOpen);
  const setPanelOpen = useArtifactsStore((s) => s.setPanelOpen);
  return (
    <div className="titlebar-main">
      <Crumb />
      <span className="grow" />
      {runtime.supportsUpdater && <UpdateBadge />}
      {view === "chat" && hasConversation && <DensitySwitch />}
      {view === "chat" && (
        <IconButton size="sm" label={panelOpen ? "Hide workbench" : "Show workbench"} active={panelOpen} onClick={() => setPanelOpen(!panelOpen)}>
          <Icon name="panel" />
        </IconButton>
      )}
    </div>
  );
}

export function TitleBar({ shell = false }: { shell?: boolean }) {
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const toggleSidebar = useShell((s) => s.toggleSidebar);
  const showPalette = usePalette((s) => s.show);
  return (
    <header className="titlebar" data-side={(shell && sidebarOpen) || undefined}>
      <div className="titlebar-side">
        {runtime.showTrafficSpacer && <div className="traffic" />}
        {runtime.showWindowBrand && (
          <span className="titlebar-brand">
            <img src="/icon.png" alt="" />
            <span>Orch</span>
          </span>
        )}
        {shell && (
          <>
            <span className="grow" />
            <IconButton size="sm" label="Search" tip={`Search threads, files and commands (${MOD}K)`} onClick={() => showPalette("all")}>
              <Icon name="search" />
            </IconButton>
            <IconButton size="sm" label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} onClick={toggleSidebar}>
              <Icon name="sidebar" />
            </IconButton>
          </>
        )}
      </div>
      {shell && <StageControls />}
    </header>
  );
}
