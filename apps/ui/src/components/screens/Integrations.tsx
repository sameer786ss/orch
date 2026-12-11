import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Tabs as TabsPrimitive } from "radix-ui";
import { useConnectorsStore, type ConnectorDto } from "../../lib/connectors";
import { errorMessage } from "../../lib/transport";
import { ConnectorIcon } from "../common/ConnectorIcon";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";

type Pending = { id: string; kind: "connect" | "disconnect" };

const CONNECT_WAIT_MS = 120_000;

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function ConnectorCard({
  connector,
  pending,
  onConnect,
  onDisconnect,
}: {
  connector: ConnectorDto;
  pending: Pending | null;
  onConnect: (id: string) => void;
  onDisconnect: (id: string) => void;
}) {
  const own = pending?.id === connector.id ? pending.kind : null;
  const busy = pending !== null && (pending.id === connector.id || pending.kind === "disconnect");
  return (
    <article className="card">
      <div className="card-head">
        <span className="card-icon">
          <ConnectorIcon id={connector.id} iconUrl={connector.iconUrl} />
        </span>
        <span className="row-body">
          <span className="truncate">{connector.name}</span>
          <span className="truncate">
            {[
              connector.category ? titleCase(connector.category) : "",
              connector.toolCount > 0 ? `${connector.toolCount} tools` : "",
            ]
              .filter(Boolean)
              .join(", ")}
          </span>
        </span>
        {connector.connected && (
          <span className="badge" data-tone="ok">
            Connected
          </span>
        )}
      </div>
      <p className="card-text">{connector.description}</p>
      {connector.connected ? (
        <Button size="sm" variant="subtle" disabled={busy} onClick={() => onDisconnect(connector.id)}>
          {own === "disconnect" ? "Disconnecting…" : "Disconnect"}
        </Button>
      ) : (
        <Button size="sm" variant="primary" disabled={busy} onClick={() => onConnect(connector.id)}>
          {own === "connect" ? "Waiting for sign-in…" : "Connect"}
        </Button>
      )}
    </article>
  );
}

export function Integrations() {
  const connectors = useConnectorsStore((s) => s.connectors);
  const loaded = useConnectorsStore((s) => s.loaded);
  const error = useConnectorsStore((s) => s.error);
  const refresh = useConnectorsStore((s) => s.refresh);
  const connectAction = useConnectorsStore((s) => s.connect);
  const disconnectAction = useConnectorsStore((s) => s.disconnect);
  const setError = useConnectorsStore((s) => s.setError);
  const [pending, setPending] = useState<Pending | null>(null);
  const [filter, setFilter] = useState("all");
  const tabsRef = useRef<HTMLDivElement>(null);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (pending?.kind !== "connect") return;
    let focusTimer = 0;
    const onFocus = () => {
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => {
        void refresh().finally(() => {
          setPending((cur) => (cur?.kind === "connect" ? null : cur));
        });
      }, 300);
    };
    const timeout = window.setTimeout(() => setPending(null), CONNECT_WAIT_MS);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(focusTimer);
      window.clearTimeout(timeout);
    };
  }, [pending, refresh]);

  useEffect(() => {
    if (pending?.kind === "connect" && (error || connectors.some((c) => c.id === pending.id && c.connected))) {
      setPending(null);
    }
  }, [connectors, error, pending]);

  const connect = useCallback(
    async (id: string) => {
      setPending({ id, kind: "connect" });
      setError(null);
      try {
        await connectAction(id);
      } catch (e) {
        setError(errorMessage(e));
        setPending(null);
      }
    },
    [connectAction, setError]
  );

  const disconnect = useCallback(
    async (id: string) => {
      setPending({ id, kind: "disconnect" });
      setError(null);
      try {
        await disconnectAction(id);
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        setPending(null);
      }
    },
    [disconnectAction, setError]
  );

  const filters = useMemo(() => {
    const categories = Array.from(new Set(connectors.map((c) => c.category).filter(Boolean))).sort();
    return [
      { id: "all", label: "All", count: connectors.length },
      { id: "connected", label: "Connected", count: connectors.filter((c) => c.connected).length },
      ...categories.map((id) => ({ id, label: titleCase(id), count: connectors.filter((c) => c.category === id).length })),
    ];
  }, [connectors]);

  const updateScrollEdges = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setScrollEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    updateScrollEdges();
    const onScroll = () => updateScrollEdges();
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    const ro = new ResizeObserver(updateScrollEdges);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      ro.disconnect();
    };
  }, [loaded, filters.length, updateScrollEdges]);

  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const active = el.querySelector<HTMLElement>('[data-state="active"]');
    active?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  }, [filter]);

  const scrollTabsBy = useCallback((dir: -1 | 1) => {
    const el = tabsRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientWidth * 0.6));
    el.scrollBy({ left: dir * step, behavior: "smooth" });
  }, []);

  const visible = useMemo(
    () =>
      filter === "all"
        ? connectors
        : filter === "connected"
          ? connectors.filter((c) => c.connected)
          : connectors.filter((c) => c.category === filter),
    [connectors, filter]
  );

  if (!loaded) {
    return (
      <div className="center">
        <span className="spinner" data-size="lg" role="status" aria-label="Loading integrations" />
      </div>
    );
  }

  return (
    <TabsPrimitive.Root value={filter} onValueChange={setFilter} className="view">
      <div className="toolbar integrations-bar">
        {scrollEdges.left && (
          <IconButton
            label="Scroll categories left"
            size="xs"
            className="integrations-scroll-btn"
            onClick={() => scrollTabsBy(-1)}
          >
            <Codicon name="chevron-left" />
          </IconButton>
        )}
        <TabsPrimitive.List
          ref={tabsRef}
          className="tabs"
          aria-label="Filter integrations"
          data-fade-left={scrollEdges.left || undefined}
          data-fade-right={scrollEdges.right || undefined}
        >
          {filters.map((f) => (
            <TabsPrimitive.Trigger key={f.id} value={f.id} className="tab">
              {f.label}
              <span className="badge">{f.count}</span>
            </TabsPrimitive.Trigger>
          ))}
        </TabsPrimitive.List>
        {scrollEdges.right && (
          <IconButton
            label="Scroll categories right"
            size="xs"
            className="integrations-scroll-btn"
            onClick={() => scrollTabsBy(1)}
          >
            <Codicon name="chevron-right" />
          </IconButton>
        )}
      </div>
      <div className="list" data-grid="">
        {error && (
          <div className="alert" role="alert">
            <span>{error}</span>
            <IconButton label="Dismiss" size="xs" onClick={() => setError(null)}>
              <Codicon name="close" />
            </IconButton>
          </div>
        )}
        {visible.map((c) => (
          <ConnectorCard key={c.id} connector={c} pending={pending} onConnect={connect} onDisconnect={disconnect} />
        ))}
        {visible.length === 0 && (
          <p className="empty">
            {filter === "all" ? "No integrations available" : "No integrations in this category"}
          </p>
        )}
      </div>
      <div className="foot integrations-foot">
        Connected accounts are available automatically in every conversation.
      </div>
    </TabsPrimitive.Root>
  );
}
