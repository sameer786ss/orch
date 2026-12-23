import { useEffect, useMemo, useState } from "react";
import type { ComposioToolkitDto } from "@orch/api-client";
import {
  connectorCategories,
  handleConnectorsOAuthCallback,
  refreshConnectors,
  useConnectToolkitMutation,
  useConnectorErrorStore,
  useConnectorsQuery,
  useDisconnectToolkitMutation,
} from "../../lib/connectors";
import { runtime } from "../../lib/runtime";
import { errorMessage } from "../../lib/transport";
import { ConnectorIcon } from "../common/ConnectorIcon";
import { Alert } from "../ui/Alert";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { CenterSpinner, LoadingSpinner } from "../ui/Shimmer";

type PendingMap = Record<string, "connect" | "disconnect">;

const CONNECT_WAIT_MS = 120_000;
const CATALOG_PAGE_SIZE = 60;

function formatCategoryLabel(raw: string): string {
  return raw
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function ConnectorCard({
  connector,
  pending,
  onConnect,
  onDisconnect,
}: {
  connector: ComposioToolkitDto;
  pending: PendingMap;
  onConnect: (slug: string) => void;
  onDisconnect: (slug: string) => void;
}) {
  const own = pending[connector.slug] ?? null;
  const busy = own !== null;
  const categories = connectorCategories(connector);
  const meta = formatCategoryLabel(categories[0] ?? "Other");

  return (
    <article className="int-card">
      <div className="int-card-top">
        <span className="int-logo">
          <ConnectorIcon id={connector.slug} logo={connector.logo} fallback={<Icon name="blocks" />} />
        </span>
        <div className="int-card-heading">
          <h3 className="truncate">{connector.name}</h3>
          {meta && <span className="int-card-meta truncate">{meta}</span>}
        </div>
      </div>

      <p className="int-card-desc">{connector.description}</p>

      <div className="int-card-foot">
        <span className="int-status" data-state={own ? "pending" : connector.connected ? "connected" : "idle"}>
          {own === "connect" ? (
            <>
              <LoadingSpinner />
              <span>Authorizing…</span>
            </>
          ) : own === "disconnect" ? (
            <>
              <LoadingSpinner />
              <span>Disconnecting…</span>
            </>
          ) : connector.connected ? (
            <>
              <Icon name="check" />
              <span>Connected</span>
            </>
          ) : (
            <span>OAuth</span>
          )}
        </span>

        {connector.connected ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDisconnect(connector.slug)}>
            Disconnect
          </Button>
        ) : (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => onConnect(connector.slug)}>
            Connect
          </Button>
        )}
      </div>
    </article>
  );
}

export function Integrations() {
  const {
    data: connectors = [],
    isPending,
    isSuccess: loaded,
    error: queryError,
  } = useConnectorsQuery();
  const connectMutation = useConnectToolkitMutation();
  const disconnectMutation = useDisconnectToolkitMutation();
  const oauthError = useConnectorErrorStore((s) => s.error);
  const setOauthError = useConnectorErrorStore((s) => s.setError);
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? oauthError ?? (queryError ? errorMessage(queryError) : null);
  const [pending, setPending] = useState<PendingMap>({});
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [visibleLimit, setVisibleLimit] = useState(CATALOG_PAGE_SIZE);

  useEffect(() => {
    const oauthParams = runtime.navigation.consumeConnectorOAuthParams();
    if (oauthParams) {
      void handleConnectorsOAuthCallback(oauthParams);
    } else {
      void refreshConnectors();
    }
  }, []);

  const hasConnecting = Object.values(pending).some((kind) => kind === "connect");

  useEffect(() => {
    if (!hasConnecting) return;
    let focusTimer = 0;
    const onFocus = () => {
      window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => {
        void refreshConnectors();
      }, 300);
    };
    const timeout = window.setTimeout(() => {
      setPending((cur) => {
        const next: PendingMap = {};
        for (const [k, v] of Object.entries(cur)) {
          if (v !== "connect") next[k] = v;
        }
        return next;
      });
    }, CONNECT_WAIT_MS);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.clearTimeout(focusTimer);
      window.clearTimeout(timeout);
    };
  }, [hasConnecting]);

  useEffect(() => {
    if (!hasConnecting) return;
    setPending((cur) => {
      let changed = false;
      const next = { ...cur };
      for (const [slug, kind] of Object.entries(cur)) {
        if (kind !== "connect") continue;
        if (error || connectors.some((c) => c.slug === slug && c.connected)) {
          delete next[slug];
          changed = true;
        }
      }
      return changed ? next : cur;
    });
  }, [connectors, error, hasConnecting]);

  const clearErrors = () => {
    setError(null);
    setOauthError(null);
  };

  const connect = async (slug: string) => {
    setPending((cur) => ({ ...cur, [slug]: "connect" }));
    clearErrors();
    try {
      const redirected = await connectMutation.mutateAsync(slug);
      if (!redirected) {
        setPending((cur) => {
          const next = { ...cur };
          delete next[slug];
          return next;
        });
      }
    } catch (e) {
      setError(errorMessage(e));
      setPending((cur) => {
        const next = { ...cur };
        delete next[slug];
        return next;
      });
    }
  };

  const disconnect = async (slug: string) => {
    const connectionId = connectors.find((c) => c.slug === slug)?.connectionId;
    if (!connectionId) return;
    setPending((cur) => ({ ...cur, [slug]: "disconnect" }));
    clearErrors();
    try {
      await disconnectMutation.mutateAsync({ slug, connectionId });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setPending((cur) => {
        const next = { ...cur };
        delete next[slug];
        return next;
      });
    }
  };

  const connectedCount = connectors.filter((c) => c.connected).length;

  const filters = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const c of connectors) {
      const seenForItem = new Set<string>();
      for (const raw of connectorCategories(c)) {
        const key = raw.toLowerCase();
        if (seenForItem.has(key)) continue;
        seenForItem.add(key);
        const existing = counts.get(key);
        if (existing) existing.count += 1;
        else counts.set(key, { label: formatCategoryLabel(raw), count: 1 });
      }
    }
    const sorted = Array.from(counts.entries()).sort((a, b) =>
      b[1].count !== a[1].count ? b[1].count - a[1].count : a[1].label.localeCompare(b[1].label),
    );
    return [
      { id: "all", label: "All", count: connectors.length },
      { id: "connected", label: "Connected", count: connectedCount },
      ...sorted.map(([id, info]) => ({ id, label: info.label, count: info.count })),
    ];
  }, [connectors, connectedCount]);

  const activeFilter =
    filter === "all" || filter === "connected" || filters.some((f) => f.id === filter) ? filter : "all";

  const selectFilter = (next: string) => {
    setFilter(next);
    setVisibleLimit(CATALOG_PAGE_SIZE);
  };

  const setSearchQuery = (next: string) => {
    setQuery(next);
    setVisibleLimit(CATALOG_PAGE_SIZE);
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return connectors.filter((c) => {
      const cats = connectorCategories(c);
      if (activeFilter === "connected" && !c.connected) return false;
      if (activeFilter !== "all" && activeFilter !== "connected" && !cats.some((cat) => cat.toLowerCase() === activeFilter)) {
        return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.slug.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        cats.some((cat) => cat.toLowerCase().includes(q) || formatCategoryLabel(cat).toLowerCase().includes(q))
      );
    });
  }, [connectors, activeFilter, query]);

  if (isPending && !loaded) {
    return <CenterSpinner label="Loading integrations" />;
  }

  const splitView = activeFilter === "all" && !query.trim() && connectedCount > 0;
  const connectedList = splitView ? visible.filter((c) => c.connected) : [];
  const availableList = splitView ? visible.filter((c) => !c.connected) : visible;
  const pagedAvailable = availableList.slice(0, visibleLimit);
  const remainingCount = availableList.length - pagedAvailable.length;

  return (
    <div className="view int-view">
      <div className="int-scroll">
        <div className="int-container">
          <header className="int-header">
            <div className="int-header-copy">
              <h1>Integrations</h1>
              <p className="int-header-meta">
                {connectedCount} of {connectors.length} connected · available in every workspace and thread
              </p>
            </div>
            <label className="int-search">
              <Icon name="search" />
              <input
                type="text"
                value={query}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search integrations"
                aria-label="Search integrations"
                spellCheck={false}
              />
              {query && (
                <IconButton label="Clear search" size="xs" onClick={() => setSearchQuery("")}>
                  <Icon name="x" />
                </IconButton>
              )}
            </label>
          </header>
          <div className="int-tabs" role="group" aria-label="Filter integrations">
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                className="int-tab"
                aria-pressed={activeFilter === f.id}
                onClick={() => selectFilter(f.id)}
              >
                <span>{f.label}</span>
                <span className="int-tab-count">{f.count}</span>
              </button>
            ))}
          </div>
          {error && <Alert message={error} onDismiss={clearErrors} />}

          <div className="int-sections">
            {splitView && connectedList.length > 0 && (
              <section className="int-section">
                <div className="int-section-head">
                  <h2>Connected</h2>
                  <span className="int-section-count">{connectedList.length} active</span>
                </div>
                <div className="int-grid">
                  {connectedList.map((c) => (
                    <ConnectorCard
                      key={c.slug}
                      connector={c}
                      pending={pending}
                      onConnect={(slug) => void connect(slug)}
                      onDisconnect={(slug) => void disconnect(slug)}
                    />
                  ))}
                </div>
              </section>
            )}

            {availableList.length > 0 && (
              <section className="int-section">
                {splitView && (
                  <div className="int-section-head">
                    <h2>Directory</h2>
                    <span className="int-section-count">{availableList.length} available</span>
                  </div>
                )}
                <div className="int-grid">
                  {pagedAvailable.map((c) => (
                    <ConnectorCard
                      key={c.slug}
                      connector={c}
                      pending={pending}
                      onConnect={(slug) => void connect(slug)}
                      onDisconnect={(slug) => void disconnect(slug)}
                    />
                  ))}
                </div>
                {remainingCount > 0 && (
                  <div className="int-more">
                    <Button
                      size="sm"
                      variant="subtle"
                      onClick={() => setVisibleLimit((n) => n + CATALOG_PAGE_SIZE)}
                    >
                      Show more ({remainingCount} remaining)
                    </Button>
                  </div>
                )}
              </section>
            )}

            {visible.length === 0 && (
              <div className="int-empty">
                <p>
                  {query.trim()
                    ? `No integrations match "${query.trim()}".`
                    : activeFilter === "connected"
                      ? "No integrations connected yet."
                      : "No integrations in this category."}
                </p>
                {(query.trim() || activeFilter !== "all") && (
                  <Button
                    size="sm"
                    variant="subtle"
                    onClick={() => {
                      setSearchQuery("");
                      selectFilter("all");
                    }}
                  >
                    Reset filters
                  </Button>
                )}
              </div>
            )}
          </div>

          <footer className="int-note">
            Accounts connect with OAuth. Orch only calls an integration when a thread needs it, and every call shows up as a step.
          </footer>
        </div>
      </div>
    </div>
  );
}
