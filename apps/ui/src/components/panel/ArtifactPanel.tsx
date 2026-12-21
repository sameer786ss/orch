import { Suspense, useEffect, useState } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { activeTabId, useArtifactsStore, type ArtifactTab } from "../../lib/artifacts";
import { lazyWithReload } from "../../lib/lazy";
import { Sentry } from "../../lib/sentry";
import { getBasename, getExt } from "../../lib/utils";
import { FinderLogo } from "../common/BrandIcons";
import { FileIcon } from "../common/FileIcon";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { LoadingSpinner } from "../ui/Shimmer";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Tooltip } from "../ui/Tooltip";
import { useFileFinder } from "./FileFinder";

const TerminalView = lazyWithReload(() => import("./TerminalView").then((m) => ({ default: m.TerminalView })));

const FileViewer = lazyWithReload(() => import("./FileViewer").then((m) => ({ default: m.FileViewer })));
const PdfViewer = lazyWithReload(() => import("./viewers/PdfViewer").then((m) => ({ default: m.PdfViewer })));
const DocxViewer = lazyWithReload(() => import("./viewers/DocxViewer").then((m) => ({ default: m.DocxViewer })));
const XlsxViewer = lazyWithReload(() => import("./viewers/XlsxViewer").then((m) => ({ default: m.XlsxViewer })));
const PptxViewer = lazyWithReload(() => import("./viewers/PptxViewer").then((m) => ({ default: m.PptxViewer })));

const LOADING = (
  <div className="center">
    <LoadingSpinner size={20} label="Loading viewer" />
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
          const isActive = tab.id === active;
          return (
            <div
              key={tab.id}
              className="tab"
              data-state={isActive ? "active" : "inactive"}
              onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}
            >
              <TabsPrimitive.Trigger value={tab.id} className="tab-trigger" title={tab.path ?? name}>
                <span className="tab-icon">
                  <TabIcon tab={tab} />
                </span>
                <span className="truncate">{name}</span>
              </TabsPrimitive.Trigger>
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
            </div>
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
              <FinderLogo />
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
  const version = useArtifactsStore((s) => (path ? s.fileVersions[path] ?? 0 : 0));
  const key = `${path}:${version}`;
  if (tab.kind === "pdf") return <PdfViewer key={key} path={path} active={active} />;
  if (tab.kind === "docx") return <DocxViewer key={key} path={path} />;
  if (tab.kind === "xlsx") return <XlsxViewer key={key} path={path} />;
  if (tab.kind === "pptx") return <PptxViewer key={key} path={path} active={active} />;
  return <FileViewer path={path} inlineContent={tab.inlineContent} label={tab.label} />;
}

function TabBody({ tab, active }: { tab: ArtifactTab; active: boolean }) {
  const [rendered, setRendered] = useState(active);
  useEffect(() => {
    if (active && !rendered) {
      setRendered(true);
    }
  }, [active, rendered]);
  if (!rendered && !active) return null;

  const ext = tab.path ? getExt(tab.path) || "none" : tab.inlineContent ? "md" : "terminal";

  return (
    <div className="panel-tab" hidden={!active}>
      <Sentry.ErrorBoundary
        beforeCapture={(scope) => {
          scope.setTag("artifact.kind", tab.kind);
          scope.setTag("artifact.extension", ext);
        }}
        fallback={({ error, resetError }) => (
          <div className="center">
            <div className="fatal" role="alert">
              <h2>Unable to render {tabName(tab)}</h2>
              <p>{error instanceof Error ? error.message : "Failed to render artifact"}</p>
              <Button variant="subtle" onClick={resetError}>
                Retry
              </Button>
            </div>
          </div>
        )}
      >
        {tab.kind === "terminal" ? (
          <Suspense fallback={LOADING}>
            <TerminalView id={tab.id} />
          </Suspense>
        ) : (
          (tab.path || tab.inlineContent) && (
            <Suspense fallback={LOADING}>
              <DocumentViewer tab={tab} active={active} />
            </Suspense>
          )
        )}
      </Sentry.ErrorBoundary>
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
          <FinderLogo />
          <span>Browse files</span>
        </button>
        <button type="button" className="card" data-center="" onClick={openTerminal}>
          <Codicon name="terminal" />
          <span>New terminal</span>
        </button>
      </div>
      <p>Files, diffs, and terminals the agent touches open here automatically.</p>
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
        <IconButton size="sm" label="Workspace files" onClick={() => setFinderOpen(true)}>
          <FinderLogo />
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
