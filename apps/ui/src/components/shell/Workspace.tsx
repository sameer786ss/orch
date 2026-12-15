import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Group, Panel, Separator, useGroupRef, type Layout } from "react-resizable-panels";
import { useArtifactsStore } from "../../lib/artifacts";
import { ChatView } from "../chat/ChatView";
import { ChatHeader } from "./ChatHeader";
import { ShimmerBlock } from "../ui/Shimmer";
import { useShell } from "./shellStore";

const ArtifactPanel = lazy(() => import("../panel/ArtifactPanel").then((m) => ({ default: m.ArtifactPanel })));
const Integrations = lazy(() => import("../screens/Integrations").then((m) => ({ default: m.Integrations })));

const PANE_LOADING = (
  <div className="center">
    <ShimmerBlock width={140} height={14} label="Loading view" />
  </div>
);

const DEFAULT_PANEL_PCT = 42;

function layoutFor(shown: boolean, maximized: boolean, panelPct: number): Layout {
  if (!shown) return { chat: 100, artifacts: 0 };
  if (maximized) return { chat: 0, artifacts: 100 };
  return { chat: 100 - panelPct, artifacts: panelPct };
}

function sameLayout(a: Layout, b: Layout): boolean {
  return Math.abs((a.chat ?? 0) - (b.chat ?? 0)) < 0.1 && Math.abs((a.artifacts ?? 0) - (b.artifacts ?? 0)) < 0.1;
}

export function Workspace() {
  const view = useShell((s) => s.view);
  const viewportClass = useShell((s) => s.viewportClass);
  const panelOpen = useArtifactsStore((s) => s.panelOpen);
  const maximized = useArtifactsStore((s) => s.maximized);
  const panelShown = view === "chat" && panelOpen;
  const effectiveMaximized = maximized || viewportClass === "compact";
  const split = panelShown && !effectiveMaximized;
  const minPaneSize = viewportClass === "compact" ? 200 : 280;

  const groupRef = useGroupRef();
  const panelPct = useRef(DEFAULT_PANEL_PCT);
  const [initialLayout] = useState(() => layoutFor(panelShown, effectiveMaximized, DEFAULT_PANEL_PCT));
  const [panelMounted, setPanelMounted] = useState(panelShown);

  useEffect(() => {
    if (panelShown && !panelMounted) {
      setPanelMounted(true);
    }
  }, [panelShown, panelMounted]);

  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    const next = layoutFor(panelShown, effectiveMaximized, panelPct.current);
    if (sameLayout(group.getLayout(), next)) return;
    group.setLayout(next);
  }, [panelShown, effectiveMaximized, groupRef]);

  return (
    <Group
      orientation="horizontal"
      className="workspace"
      groupRef={groupRef}
      defaultLayout={initialLayout}
      data-maximized={(panelShown && effectiveMaximized) || undefined}
      onLayoutChanged={(layout, meta) => {
        const chat = layout.chat ?? 0;
        const artifacts = layout.artifacts ?? 0;
        if (chat > 0 && artifacts > 0) panelPct.current = artifacts;
        if (!meta.isUserInteraction) return;
        const store = useArtifactsStore.getState();
        if (!store.panelOpen || store.maximized || viewportClass === "compact") return;
        if (artifacts === 0) store.setPanelOpen(false);
        else if (chat === 0) store.toggleMaximized();
      }}
    >
      <Panel id="chat" className="pane" style={{ overflow: "hidden" }} minSize={minPaneSize} collapsible collapsedSize={0}>
        <section className="col">
          <ChatHeader />
          <div className="stage">
            <div
              className="view"
              data-inactive={view !== "chat" || undefined}
              aria-hidden={view !== "chat" || undefined}
              inert={view !== "chat"}
            >
              <ChatView visible={view === "chat"} />
            </div>
            {view === "integrations" && (
              <div className="view view-overlay">
                <Suspense fallback={PANE_LOADING}>
                  <Integrations />
                </Suspense>
              </div>
            )}
          </div>
        </section>
      </Panel>
      <Separator className="gutter" disabled={!split} />
      <Panel id="artifacts" className="pane" style={{ overflow: "hidden" }} minSize={minPaneSize} collapsible collapsedSize={0}>
        <section className="col" inert={!panelShown}>
          {panelMounted ? (
            <Suspense fallback={PANE_LOADING}>
              <ArtifactPanel visible={panelShown} />
            </Suspense>
          ) : null}
        </section>
      </Panel>
    </Group>
  );
}
