import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComposioToolkitDto } from "@orch/api-client";
import * as m from "motion/react-m";
import { Tabs as TabsPrimitive } from "radix-ui";
import {
  connectorCategories,
  handleConnectorsOAuthCallback,
  refreshConnectors,
  useConnectToolkitMutation,
  useConnectorErrorStore,
  useConnectorsQuery,
  useDisconnectToolkitMutation,
} from "../../lib/connectors";
import { MOTION_FAST } from "../../lib/motion";
import { runtime } from "../../lib/runtime";
import { errorMessage } from "../../lib/transport";
import { ConnectorIcon } from "../common/ConnectorIcon";
import { Alert } from "../ui/Alert";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { LoadingSpinner } from "../ui/Shimmer";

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
    <article className="int-card" data-connected={connector.connected || undefined}>
      <div className="int-card-top">
        <span className="int-logo">
          <ConnectorIcon id={connector.slug} logo={connector.logo} fallback={<Codicon name="extensions" />} />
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
              <Codicon name="check" />
              <span>Connected</span>
            </>
          ) : (
            <span>OAuth ready</span>
          )}
        </span>

        {connector.connected ? (
          <Button size="sm" variant="subtle" disabled={busy} onClick={() => onDisconnect(connector.slug)}>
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
  const tabsRef = useRef<HTMLDivElement>(null);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const oauthParams = runtime.navigation.consumeConnectorOAuthParams();
    if (oauthParams) {
      void handleConnectorsOAuthCallback(oauthParams);
    } else {
      void refreshConnectors();
    }
  }, []);

  useEffect(() => {
    setVisibleLimit(CATALOG_PAGE_SIZE);
  }, [filter, query]);

  const connectingSlugs = Object.entries(pending)
    .filter(([, kind]) => kind === "connect")
    .map(([slug]) => slug);
  const hasConnecting = connectingSlugs.length > 0;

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

  const clearErrors = useCallback(() => {
    setError(null);
    setOauthError(null);
  }, [setOauthError]);

  const connect = useCallback(
    async (slug: string) => {
      setPending((cur) => ({ ...cur, [slug]: "connect" }));
      clearErrors();
      try {
        await connectMutation.mutateAsync(slug);
      } catch (e) {
        setError(errorMessage(e));
        setPending((cur) => {
          const next = { ...cur };
          delete next[slug];
          return next;
        });
      }
    },
    [clearErrors, connectMutation],
  );

  const disconnect = useCallback(
    async (slug: string) => {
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
    },
    [clearErrors, connectors, disconnectMutation],
  );

  const connectedCount = useMemo(() => connectors.filter((c) => c.connected).length, [connectors]);

  const filters = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const c of connectors) {
      const seenForItem = new Set<string>();
      for (const raw of connectorCategories(c)) {
        const key = raw.toLowerCase();
        if (seenForItem.has(key)) continue;
        seenForItem.add(key);
        const existing = counts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key, { label: formatCategoryLabel(raw), count: 1 });
        }
      }
    }
    const sorted = Array.from(counts.entries()).sort((a, b) => {
      if (b[1].count !== a[1].count) return b[1].count - a[1].count;
      return a[1].label.localeCompare(b[1].label);
    });
    return [
      { id: "all", label: "All", count: connectors.length },
      { id: "connected", label: "Connected", count: connectedCount },
      ...sorted.map(([id, info]) => ({
        id,
        label: info.label,
        count: info.count,
      })),
    ];
  }, [connectors, connectedCount]);

  useEffect(() => {
    if (filter !== "all" && filter !== "connected" && !filters.some((f) => f.id === filter)) {
      setFilter("all");
    }
  }, [filter, filters]);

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
    let raf = 0;
    const ro = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        updateScrollEdges();
      });
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      ro.disconnect();
    };
  }, [loaded, filters.length, updateScrollEdges]);

  const scrollTabsBy = useCallback((dir: -1 | 1) => {
    const el = tabsRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientWidth * 0.6));
    el.scrollBy({ left: dir * step, behavior: "smooth" });
  }, []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return connectors.filter((c) => {
      const cats = connectorCategories(c);
      if (filter === "connected" && !c.connected) return false;
      if (filter !== "all" && filter !== "connected" && !cats.some((cat) => cat.toLowerCase() === filter)) {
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
  }, [connectors, filter, query]);

  const splitView = filter === "all" && !query.trim() && connectedCount > 0;
  const connectedList = useMemo(() => (splitView ? visible.filter((c) => c.connected) : []), [splitView, visible]);
  const availableList = useMemo(() => (splitView ? visible.filter((c) => !c.connected) : visible), [splitView, visible]);
  const pagedAvailable = useMemo(() => availableList.slice(0, visibleLimit), [availableList, visibleLimit]);
  const remainingCount = availableList.length - pagedAvailable.length;

  if (isPending && !loaded) {
    return (
      <div className="center">
        <LoadingSpinner size={20} label="Loading integrations" />
      </div>
    );
  }

  return (
    <TabsPrimitive.Root value={filter} onValueChange={setFilter} className="view int-view">
      <div className="int-scroll">
        <div className="int-container">
          <header className="int-header">
            <div className="int-header-copy">
              <h1>Integrations</h1>
              <p className="int-header-meta">
                <span>{connectedCount} of {connectors.length} connected</span>
                <span aria-hidden="true">·</span>
                <span>Available across every workspace conversation</span>
              </p>
            </div>
            <label className="int-search">
              <Codicon name="search" className="int-search-icon" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search connectors…"
                aria-label="Search integrations"
                spellCheck={false}
              />
              {query && (
                <IconButton label="Clear search" size="xs" onClick={() => setQuery("")}>
                  <Codicon name="close" />
                </IconButton>
              )}
            </label>
          </header>

          <div className="int-bar">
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
              className="int-tabs"
              aria-label="Filter integrations"
              data-fade-left={scrollEdges.left || undefined}
              data-fade-right={scrollEdges.right || undefined}
            >
              {filters.map((f) => (
                <TabsPrimitive.Trigger key={f.id} value={f.id} className="int-tab">
                  <span>{f.label}</span>
                  <span className="int-tab-count">{f.count}</span>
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

          {error && <Alert message={error} onDismiss={clearErrors} />}

          <m.div
            key={filter}
            className="int-sections"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={MOTION_FAST}
          >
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
                      onConnect={connect}
                      onDisconnect={disconnect}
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
                      onConnect={connect}
                      onDisconnect={disconnect}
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
                    : filter === "connected"
                      ? "No integrations connected yet."
                      : "No integrations in this category."}
                </p>
                {(query.trim() || filter !== "all") && (
                  <Button
                    size="sm"
                    variant="subtle"
                    onClick={() => {
                      setQuery("");
                      setFilter("all");
                    }}
                  >
                    Reset filters
                  </Button>
                )}
              </div>
            )}
          </m.div>

          <footer className="int-note">
            Connected accounts authenticate via OAuth and become available across every workspace conversation.
          </footer>
        </div>
      </div>
    </TabsPrimitive.Root>
  );
}
