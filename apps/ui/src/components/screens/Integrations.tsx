import { useCallback, useEffect, useMemo, useState } from "react";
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
        <TabsPrimitive.List
          className="tabs"
          aria-label="Filter integrations"
          onWheel={(e) => {
            if (e.deltaY !== 0 && e.deltaX === 0) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
        >
          {filters.map((f) => (
            <TabsPrimitive.Trigger
              key={f.id}
              value={f.id}
              className="tab"
              onFocus={(e) => {
                e.currentTarget.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
              }}
            >
              {f.label}
              <span className="badge">{f.count}</span>
            </TabsPrimitive.Trigger>
          ))}
        </TabsPrimitive.List>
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
