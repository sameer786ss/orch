import { Suspense, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { useArtifactsStore } from "../../lib/artifacts";
import { lazyWithReload } from "../../lib/lazy";
import { ChatView } from "../chat/ChatView";
import { CenterSpinner } from "../ui/Shimmer";
import { useShell } from "./shellStore";

const ArtifactPanel = lazyWithReload(() => import("../panel/ArtifactPanel").then((m) => ({ default: m.ArtifactPanel })));
const Integrations = lazyWithReload(() => import("../screens/Integrations").then((m) => ({ default: m.Integrations })));

const DEFAULT_PANEL_PCT = 42;

export function Workspace() {
  const view = useShell((s) => s.view);
  const viewportClass = useShell((s) => s.viewportClass);
  const panelOpen = useArtifactsStore((s) => s.panelOpen);
  const maximized = useArtifactsStore((s) => s.maximized);
  const panelShown = view === "chat" && panelOpen;
  const effectiveMaximized = maximized || viewportClass === "compact";
  const split = panelShown && !effectiveMaximized;
  const minPaneSize = viewportClass === "compact" ? 200 : 280;

  const chatRef = usePanelRef();
  const artifactsRef = usePanelRef();
  const panelPct = useRef(DEFAULT_PANEL_PCT);
  const [initialLayout] = useState(() =>
    !panelShown
      ? { chat: 100, artifacts: 0 }
      : effectiveMaximized
        ? { chat: 0, artifacts: 100 }
        : { chat: 100 - DEFAULT_PANEL_PCT, artifacts: DEFAULT_PANEL_PCT },
  );
  const [panelMounted, setPanelMounted] = useState(panelShown);
  const renderPanel = panelShown || panelMounted;

  useEffect(() => {
    if (panelShown && !panelMounted) setPanelMounted(true);
  }, [panelShown, panelMounted]);

  useEffect(() => {
    const chat = chatRef.current;
    const artifacts = artifactsRef.current;
    if (!chat || !artifacts) return;
    if (!panelShown) {
      if (chat.isCollapsed()) chat.expand();
      if (!artifacts.isCollapsed()) artifacts.collapse();
    } else if (effectiveMaximized) {
      if (!chat.isCollapsed()) chat.collapse();
      artifacts.resize("100%");
    } else {
      if (chat.isCollapsed()) chat.expand();
      if (artifacts.isCollapsed() || artifacts.getSize().asPercentage > 99.5) {
        artifacts.resize(`${panelPct.current}%`);
      }
    }
  }, [panelShown, effectiveMaximized, chatRef, artifactsRef]);

  return (
    <Group
      orientation="horizontal"
      className="workspace"
      defaultLayout={initialLayout}
      data-maximized={(panelShown && effectiveMaximized) || undefined}
      onLayoutChanged={(layout, meta) => {
        if (!meta.isUserInteraction) return;
        const store = useArtifactsStore.getState();
        if (!store.panelOpen || store.maximized || viewportClass === "compact") return;
        const chat = layout.chat ?? 0;
        const artifacts = layout.artifacts ?? 0;
        if (artifacts === 0) store.setPanelOpen(false);
        else if (chat === 0) store.toggleMaximized();
      }}
    >
      <Panel id="chat" panelRef={chatRef} className="pane" minSize={minPaneSize} collapsible collapsedSize={0}>
        <section className="col">
          <div className="stage">
            <div
              className="view"
              data-inactive={view !== "chat" || undefined}
              inert={view !== "chat"}
            >
              <ChatView visible={view === "chat"} />
            </div>
            {view === "integrations" && (
              <div className="view view-overlay">
                <Suspense fallback={<CenterSpinner label="Loading view" />}>
                  <Integrations />
                </Suspense>
              </div>
            )}
          </div>
        </section>
      </Panel>
      <Separator className="gutter" disabled={!split} />
      <Panel
        id="artifacts"
        panelRef={artifactsRef}
        className="pane"
        minSize={minPaneSize}
        collapsible
        collapsedSize={0}
        onResize={(size) => {
          if (size.asPercentage > 0 && size.asPercentage < 100) {
            panelPct.current = size.asPercentage;
          }
        }}
      >
        <section className="col" inert={!panelShown}>
          {renderPanel ? (
            <Suspense fallback={<CenterSpinner label="Loading view" />}>
              <ArtifactPanel visible={panelShown} />
            </Suspense>
          ) : null}
        </section>
      </Panel>
    </Group>
  );
}
