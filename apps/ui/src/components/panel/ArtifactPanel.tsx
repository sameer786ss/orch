import * as Sentry from "@sentry/react";
import { Suspense, useEffect, useState } from "react";
import { basenameOfPath, fileExt } from "@orch/api-client/pure";
import { Tabs as TabsPrimitive } from "radix-ui";
import { activeTabId, useArtifactsStore, type ArtifactTab } from "../../lib/artifacts";
import { lazyWithReload } from "../../lib/lazy";
import { FileIcon } from "../common/FileIcon";
import { usePalette } from "../shell/shellStore";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { CenterSpinner } from "../ui/Shimmer";
import { Tooltip } from "../ui/Tooltip";

const TerminalView = lazyWithReload(() => import("./TerminalView").then((m) => ({ default: m.TerminalView })));
const FileViewer = lazyWithReload(() => import("./FileViewer").then((m) => ({ default: m.FileViewer })));
const PdfViewer = lazyWithReload(() => import("./viewers/PdfViewer").then((m) => ({ default: m.PdfViewer })));
const DocxViewer = lazyWithReload(() => import("./viewers/DocxViewer").then((m) => ({ default: m.DocxViewer })));
const XlsxViewer = lazyWithReload(() => import("./viewers/XlsxViewer").then((m) => ({ default: m.XlsxViewer })));
const PptxViewer = lazyWithReload(() => import("./viewers/PptxViewer").then((m) => ({ default: m.PptxViewer })));

function tabName(tab: ArtifactTab): string {
  if (tab.kind === "terminal") return tab.label ?? "Terminal";
  return tab.label ?? (tab.path ? basenameOfPath(tab.path) : tab.kind.toUpperCase());
}

function TabIcon({ tab }: { tab: ArtifactTab }) {
  if (tab.kind === "terminal") return <Icon name="terminal" />;
  return <FileIcon name={tab.path ? basenameOfPath(tab.path) : `file.${tab.kind}`} />;
}

function TabBar({ tabs, active }: { tabs: ArtifactTab[]; active: string | null }) {
  const closeTab = useArtifactsStore((s) => s.closeTab);
  const openTerminal = useArtifactsStore((s) => s.openTerminal);
  const showPalette = usePalette((s) => s.show);

  return (
    <TabsPrimitive.List className="tabs" aria-label="Open files and terminals">
      {tabs.map((tab) => {
        const name = tabName(tab);
        return (
          <div key={tab.id} className="tab" data-state={tab.id === active ? "active" : "inactive"} onAuxClick={(e) => e.button === 1 && closeTab(tab.id)}>
            <TabsPrimitive.Trigger value={tab.id} className="tab-trigger" title={tab.path ?? name}>
              <TabIcon tab={tab} />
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
              <Icon name="x" />
            </button>
          </div>
        );
      })}
      <Menu>
        <Tooltip content="New tab" side="bottom">
          <MenuTrigger asChild>
            <Button icon size="sm" aria-label="New tab">
              <Icon name="plus" />
            </Button>
          </MenuTrigger>
        </Tooltip>
        <MenuContent align="start">
          <MenuItem onSelect={openTerminal}>
            <Icon name="terminal" />
            <span className="row-label">New terminal</span>
          </MenuItem>
          <MenuItem onSelect={() => showPalette("files")}>
            <Icon name="files" />
            <span className="row-label">Open file…</span>
          </MenuItem>
        </MenuContent>
      </Menu>
    </TabsPrimitive.List>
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
  return <FileViewer key={path} path={path} />;
}

function TabBody({ tab, active }: { tab: ArtifactTab; active: boolean }) {
  const [mounted, setMounted] = useState(active);
  const rendered = active || mounted;
  useEffect(() => {
    if (active && !mounted) setMounted(true);
  }, [active, mounted]);
  const ext = tab.path ? fileExt(tab.path) || "none" : "terminal";

  return (
    <TabsPrimitive.Content value={tab.id} forceMount asChild>
      <div className="panel-tab" hidden={!active}>
        {rendered && (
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
            <Suspense fallback={<CenterSpinner label="Loading viewer" />}>
              {tab.kind === "terminal" ? <TerminalView id={tab.id} /> : tab.path && <DocumentViewer tab={tab} active={active} />}
            </Suspense>
          </Sentry.ErrorBoundary>
        )}
      </div>
    </TabsPrimitive.Content>
  );
}

function Launcher() {
  const openTerminal = useArtifactsStore((s) => s.openTerminal);
  const showPalette = usePalette((s) => s.show);
  return (
    <div className="launch">
      <div className="launch-grid">
        <button type="button" className="card" onClick={() => showPalette("files")}>
          <Icon name="files" />
          <span>Open a file</span>
        </button>
        <button type="button" className="card" onClick={openTerminal}>
          <Icon name="terminal" />
          <span>New terminal</span>
        </button>
      </div>
      <p>Files and terminals Orch touches open here automatically.</p>
    </div>
  );
}

export function ArtifactPanel({ visible }: { visible: boolean }) {
  const tabs = useArtifactsStore((s) => s.tabs);
  const active = useArtifactsStore(activeTabId);
  const setActive = useArtifactsStore((s) => s.setActive);
  const maximized = useArtifactsStore((s) => s.maximized);
  const toggleMaximized = useArtifactsStore((s) => s.toggleMaximized);
  const setPanelOpen = useArtifactsStore((s) => s.setPanelOpen);

  return (
    <TabsPrimitive.Root value={active ?? ""} onValueChange={setActive} className="col">
      <div className="bar">
        <TabBar tabs={tabs} active={active} />
        <IconButton size="sm" label={maximized ? "Restore" : "Maximize"} onClick={toggleMaximized}>
          <Icon name={maximized ? "min" : "max"} />
        </IconButton>
        <IconButton size="sm" label="Close workbench" onClick={() => setPanelOpen(false)}>
          <Icon name="x" />
        </IconButton>
      </div>
      <div className="stage">
        <div className="panel-body">
          {tabs.length === 0 ? <Launcher /> : tabs.map((tab) => <TabBody key={tab.id} tab={tab} active={visible && tab.id === active} />)}
        </div>
      </div>
    </TabsPrimitive.Root>
  );
}
