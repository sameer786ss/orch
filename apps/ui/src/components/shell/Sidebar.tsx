import { memo, useEffect, useMemo, useState } from "react";
import type { ThreadSummaryDto } from "@orch/api-client";
import { useAuthStore } from "../../lib/auth";
import { useConnectorsQuery } from "../../lib/connectors";
import { threadTone, useChatStore, type ThreadTone } from "../../lib/store";
import { errorMessage } from "../../lib/transport";
import { formatRelativeTime, formatUsd } from "../../lib/utils";
import { useBudgetQuery, useThreadsQuery } from "../../lib/workspaces";
import { Avatar } from "../common/Avatar";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Meter, meterLevel } from "../ui/Meter";
import { Orbit, ShimmerText } from "../ui/Shimmer";
import { useSettings } from "./SettingsDialog";
import { showChat, useShell } from "./shellStore";

function useMinuteTick(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => !document.hidden && setTick((t) => t + 1), 30_000);
    return () => window.clearInterval(id);
  }, [active]);
}

const ThreadRow = memo(function ThreadRow({
  thread,
  active,
  tone,
  onDelete,
}: {
  thread: ThreadSummaryDto;
  active: boolean;
  tone: ThreadTone;
  onDelete: (thread: ThreadSummaryDto) => void;
}) {
  const selectThread = useChatStore((s) => s.selectThread);
  const title = thread.title || "New conversation";
  return (
    <div className="trow" data-active={active || undefined} data-tone={tone ?? undefined}>
      <button
        type="button"
        className="trow-main"
        title={`${title} · ${thread.workspaceLabel}`}
        aria-current={active ? "page" : undefined}
        onClick={() => {
          void selectThread(thread.id);
          showChat();
        }}
      >
        {tone && <span className="glyph" data-tone={tone}>{tone === "run" && <Orbit />}</span>}
        <span className="trow-text">
          <span className="trow-title truncate">{tone === "run" ? <ShimmerText>{title}</ShimmerText> : title}</span>
          {tone && <span className="trow-sub truncate">{thread.workspaceLabel} · {tone === "run" ? "Running" : "Needs your input"}</span>}
        </span>
      </button>
      <span className="trow-meta">{formatRelativeTime(thread.updatedAt)}</span>
      <Menu>
        <MenuTrigger asChild>
          <button type="button" className="trow-more" aria-label="Thread options">
            <Icon name="more" />
          </button>
        </MenuTrigger>
        <MenuContent align="start" side="right">
          <MenuItem data-danger="" onSelect={() => onDelete(thread)}>
            <Icon name="trash" />
            <span className="row-label">Delete thread…</span>
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
});

interface GroupProps {
  id: string;
  title: string;
  tone?: ThreadTone;
  items: ThreadSummaryDto[];
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  activeId: string | null;
  onDelete: (thread: ThreadSummaryDto) => void;
}

function Group({ id, title, tone = null, items, collapsed, onToggle, activeId, onDelete }: GroupProps) {
  if (items.length === 0) return null;
  const open = !collapsed.has(id);
  return (
    <section className="grp" data-tone={tone ?? undefined}>
      <button type="button" className="grp-head" aria-expanded={open} onClick={() => onToggle(id)}>
        <Icon name="chev-d" className="chevron" />
        <span className="truncate">{title}</span>
        <span className="grp-count">{items.length}</span>
      </button>
      {open && (
        <div className="grp-body">
          {items.map((t) => (
            <ThreadRow key={t.id} thread={t} active={t.id === activeId} tone={tone} onDelete={onDelete} />
          ))}
        </div>
      )}
    </section>
  );
}

function ThreadList() {
  const { data: threads = [] } = useThreadsQuery();
  const currentThreadId = useChatStore((s) => s.currentThreadId);
  const deleteThread = useChatStore((s) => s.deleteThread);
  const view = useShell((s) => s.view);
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [pendingDelete, setPendingDelete] = useState<ThreadSummaryDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  useMinuteTick(sidebarOpen);

  const groups = useMemo(() => {
    const needs: ThreadSummaryDto[] = [];
    const running: ThreadSummaryDto[] = [];
    const byWorkspace = new Map<string, ThreadSummaryDto[]>();
    for (const t of threads) {
      const tone = threadTone(t);
      if (tone === "needs") needs.push(t);
      else if (tone === "run") running.push(t);
      else byWorkspace.set(t.workspaceLabel, [...(byWorkspace.get(t.workspaceLabel) ?? []), t]);
    }
    return { needs, running, byWorkspace: [...byWorkspace] };
  }, [threads]);

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const shared = {
    collapsed,
    onToggle: toggle,
    activeId: view === "chat" ? currentThreadId : null,
    onDelete: (t: ThreadSummaryDto) => {
      setDeleteErr(null);
      setPendingDelete(t);
    },
  };

  return (
    <>
      <div className="side-scroll">
        {threads.length === 0 && <p className="side-empty">No threads yet. Start one above.</p>}
        <Group id="needs" title="Needs you" tone="needs" items={groups.needs} {...shared} />
        <Group id="run" title="Running" tone="run" items={groups.running} {...shared} />
        {groups.byWorkspace.map(([label, items]) => (
          <Group key={label} id={`ws:${label}`} title={label} items={items} {...shared} />
        ))}
      </div>
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next && !deleting) {
            setPendingDelete(null);
            setDeleteErr(null);
          }
        }}
        title="Delete thread?"
        description="This permanently deletes this thread and its history. This can't be undone."
        confirmLabel="Delete"
        pending={deleting}
        error={deleteErr}
        onConfirm={async () => {
          if (!pendingDelete) return;
          setDeleting(true);
          setDeleteErr(null);
          try {
            await deleteThread(pendingDelete.id);
            setPendingDelete(null);
          } catch (error) {
            setDeleteErr(errorMessage(error));
          } finally {
            setDeleting(false);
          }
        }}
      />
    </>
  );
}

function Usage() {
  const { data: budget } = useBudgetQuery();
  const show = useSettings((s) => s.show);
  if (!budget) return null;
  const pct = budget.limitUsd > 0 ? (budget.spentUsd / budget.limitUsd) * 100 : 0;
  return (
    <button type="button" className="usage" onClick={() => show("usage")}>
      <span className="usage-top">
        <span>{budget.exceeded ? "Usage limit reached" : "Usage this month"}</span>
        <b>
          {formatUsd(budget.spentUsd)}
          {budget.limitUsd > 0 && <span> / {formatUsd(budget.limitUsd)}</span>}
        </b>
      </span>
      <Meter value={pct} level={budget.exceeded ? "danger" : meterLevel(pct)} />
    </button>
  );
}

function Account() {
  const user = useAuthStore((s) => s.user);
  const show = useSettings((s) => s.show);
  return (
    <button type="button" className="account" onClick={() => show("account")} aria-label="Account and settings">
      <Avatar src={user?.avatarUrl} fallback={user?.initial ?? "?"} />
      <span className="account-text">
        <span className="account-name truncate">{user?.displayName ?? "You"}</span>
        <span className="account-mail truncate">{user?.email ?? "Signed in"}</span>
      </span>
      <Icon name="sliders" className="account-icon" />
    </button>
  );
}

export function Sidebar() {
  const view = useShell((s) => s.view);
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const setView = useShell((s) => s.setView);
  const newChat = useChatStore((s) => s.newChat);
  const { data: connectors = [] } = useConnectorsQuery();
  const connected = connectors.filter((c) => c.connected).length;

  return (
    <aside className="side" data-open={sidebarOpen || undefined} aria-hidden={!sidebarOpen || undefined} inert={!sidebarOpen}>
      <div className="side-body">
        <Button
          block
          className="side-new"
          onClick={() => {
            newChat();
            showChat();
          }}
        >
          <Icon name="plus" />
          <span>New thread</span>
        </Button>
        <nav className="side-nav" aria-label="Views">
          <button
            type="button"
            className="row"
            data-active={view === "integrations"}
            onClick={() => {
              setView(view === "integrations" ? "chat" : "integrations");
              if (useShell.getState().viewportClass === "compact") useShell.getState().setSidebarOpen(false);
            }}
          >
            <Icon name="blocks" />
            <span className="row-label">Integrations</span>
            {connected > 0 && <span className="row-meta">{connected}</span>}
          </button>
        </nav>
        <ThreadList />
        <div className="side-foot">
          <Usage />
          <Account />
        </div>
      </div>
    </aside>
  );
}
