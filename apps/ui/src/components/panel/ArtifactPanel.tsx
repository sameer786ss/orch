import { lazy, Suspense, useState } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { activeTabId, useArtifactsStore, type ArtifactTab } from "../../lib/artifacts";
import { getBasename } from "../../lib/utils";
import { FileIcon } from "../common/FileIcon";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Tooltip } from "../ui/Tooltip";
import { useFileFinder } from "./FileFinder";
import { TerminalView } from "./TerminalView";

const FileViewer = lazy(() => import("./FileViewer").then((m) => ({ default: m.FileViewer })));
const PdfViewer = lazy(() => import("./viewers/PdfViewer").then((m) => ({ default: m.PdfViewer })));
const DocxViewer = lazy(() => import("./viewers/DocxViewer").then((m) => ({ default: m.DocxViewer })));
const XlsxViewer = lazy(() => import("./viewers/XlsxViewer").then((m) => ({ default: m.XlsxViewer })));
const PptxViewer = lazy(() => import("./viewers/PptxViewer").then((m) => ({ default: m.PptxViewer })));

const LOADING = (
  <div className="center">
    <span className="spinner" />
  </div>
);

function tabName(tab: ArtifactTab): string {
  if (tab.kind === "terminal") return tab.label ?? "Terminal";
  return tab.label ?? (tab.path ? getBasename(tab.path) : tab.kind.toUpperCase());
}

function TabIcon({ tab }: { tab: ArtifactTab }) {
  if (tab.kind === "terminal") return <Codicon name="terminal" />;
  return <FileIcon name={tab.path ? getBasename(tab.path) : `file.${tab.kind}`} />;
}

function Tabs() {
  const tabs = useArtifactsStore((s) => s.tabs);
  const active = useArtifactsStore(activeTabId);
  const setActive = useArtifactsStore((s) => s.setActive);
  const closeTab = useArtifactsStore((s) => s.closeTab);
  const openTerminal = useArtifactsStore((s) => s.openTerminal);
  const setFinderOpen = useFileFinder((s) => s.setOpen);

  return (
    <TabsPrimitive.Root value={active ?? ""} onValueChange={setActive} asChild>
      <TabsPrimitive.List className="tabs" aria-label="Open artifacts">
        {tabs.map((tab) => {
          const name = tabName(tab);
          return (
            <TabsPrimitive.Trigger key={tab.id} value={tab.id} asChild>
              <div
                className="tab"
                title={tab.path ?? name}
                onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
              >
                <span className="tab-icon">
                  <TabIcon tab={tab} />
                  <button
                    type="button"
                    className="tab-close"
                    aria-label={`Close ${name}`}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.id);
                    }}
                  >
                    <Codicon name="close" />
                  </button>
                </span>
                <span className="truncate tab-name">{name}</span>
              </div>
            </TabsPrimitive.Trigger>
          );
        })}
        <Menu>
          <Tooltip content="New tab" side="bottom">
            <MenuTrigger asChild>
              <Button icon size="sm" aria-label="New tab">
                <Codicon name="add" />
              </Button>
            </MenuTrigger>
          </Tooltip>
          <MenuContent align="start">
            <MenuItem onSelect={openTerminal}>
              <Codicon name="terminal" />
              <span className="row-label">Terminal</span>
            </MenuItem>
            <MenuItem onSelect={() => setFinderOpen(true)}>
              <Codicon name="list-tree" />
              <span className="row-label">Files</span>
            </MenuItem>
          </MenuContent>
        </Menu>
      </TabsPrimitive.List>
    </TabsPrimitive.Root>
  );
}

function DocumentViewer({ tab, active }: { tab: ArtifactTab; active: boolean }) {
  const path = tab.path ?? "";
  const version = useArtifactsStore((s) => s.fileVersions[path] ?? 0);
  const key = `${path}:${version}`;
  if (tab.kind === "pdf") return <PdfViewer key={key} path={path} active={active} />;
  if (tab.kind === "docx") return <DocxViewer key={key} path={path} />;
  if (tab.kind === "xlsx") return <XlsxViewer key={key} path={path} />;
  if (tab.kind === "pptx") return <PptxViewer key={key} path={path} active={active} />;
  return <FileViewer path={path} />;
}

function TabBody({ tab, active }: { tab: ArtifactTab; active: boolean }) {
  const [rendered, setRendered] = useState(active);
  if (active && !rendered) {
    setRendered(true);
  }
  if (!rendered && !active) return null;

  return (
    <div className="panel-tab" hidden={!active}>
      {tab.kind === "terminal" ? (
        <TerminalView id={tab.id} />
      ) : (
        tab.path && (
          <Suspense fallback={LOADING}>
            <DocumentViewer tab={tab} active={active} />
          </Suspense>
        )
      )}
    </div>
  );
}

function Launcher() {
  const openTerminal = useArtifactsStore((s) => s.openTerminal);
  const setFinderOpen = useFileFinder((s) => s.setOpen);
  return (
    <div className="launch">
      <div className="launch-grid">
        <button type="button" className="card" data-center="" onClick={() => setFinderOpen(true)}>
          <Codicon name="list-tree" />
          Files
        </button>
        <button type="button" className="card" data-center="" onClick={openTerminal}>
          <Codicon name="terminal" />
          Terminal
        </button>
      </div>
      <p>Files the agent edits open here automatically.</p>
    </div>
  );
}

export function ArtifactPanel({ visible }: { visible: boolean }) {
  const tabs = useArtifactsStore((s) => s.tabs);
  const active = useArtifactsStore(activeTabId);
  const maximized = useArtifactsStore((s) => s.maximized);
  const setFinderOpen = useFileFinder((s) => s.setOpen);
  const toggleMaximized = useArtifactsStore((s) => s.toggleMaximized);
  const setPanelOpen = useArtifactsStore((s) => s.setPanelOpen);

  return (
    <>
      <div className="bar">
        <Tabs />
        <IconButton size="sm" label="Search files" onClick={() => setFinderOpen(true)}>
          <Codicon name="list-tree" />
        </IconButton>
        <IconButton size="sm" label={maximized ? "Restore" : "Maximize"} onClick={toggleMaximized}>
          {maximized ? <Codicon name="screen-normal" /> : <Codicon name="screen-full" />}
        </IconButton>
        <IconButton size="sm" label="Close panel" onClick={() => setPanelOpen(false)}>
          <Codicon name="close" />
        </IconButton>
      </div>
      <div className="stage">
        <div className="panel-body">
          {tabs.length === 0 ? (
            <Launcher />
          ) : (
            tabs.map((tab) => <TabBody key={tab.id} tab={tab} active={visible && tab.id === active} />)
          )}
        </div>
      </div>
    </>
  );
}
