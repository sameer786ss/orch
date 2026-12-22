import { memo, useEffect, useMemo, useState } from "react";
import type { ThreadSummaryDto } from "@orch/api-client";
import { Progress as ProgressPrimitive } from "radix-ui";
import { useAuthStore } from "../../lib/auth";
import { useChatStore } from "../../lib/store";
import { errorMessage } from "../../lib/transport";
import { formatRelativeTime, formatUsd } from "../../lib/utils";
import { useBudgetQuery, useThreadsQuery } from "../../lib/workspaces";
import { Avatar } from "../common/Avatar";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { ConfirmDialog } from "../ui/Dialog";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { ShimmerText } from "../ui/Shimmer";
import { Tooltip } from "../ui/Tooltip";
import { useAccountDialog } from "./AccountDialog";
import { useShell } from "./shellStore";

const showChat = () => {
  const s = useShell.getState();
  s.setView("chat");
  if (s.viewportClass === "compact") {
    s.setSidebarOpen(false);
  }
};

function useMinuteTick(active: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    let id: number | null = null;
    const stop = () => {
      if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };
    const start = () => {
      if (document.hidden || id !== null) return;
      id = window.setInterval(() => setTick((t) => t + 1), 30_000);
    };
    const onVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        setTick((t) => t + 1);
        start();
      }
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active]);
}

function isThreadRunning(t: ThreadSummaryDto): boolean {
  return t.activeRunStatus === "running" || t.activeRunStatus === "waiting_interaction";
}

const ThreadRow = memo(function ThreadRow({
  thread,
  active,
  onRequestDelete,
}: {
  thread: ThreadSummaryDto;
  active: boolean;
  onRequestDelete: (thread: ThreadSummaryDto) => void;
}) {
  const selectThread = useChatStore((s) => s.selectThread);
  const title = thread.title || "New conversation";
  const running = isThreadRunning(thread);

  return (
    <div className="row thread-row" data-active={active}>
      <button
        type="button"
        className="row-main thread-row-main"
        title={`${title} · ${thread.workspaceLabel}`}
        aria-current={active ? "page" : undefined}
        onClick={() => {
          void selectThread(thread.id);
          showChat();
        }}
      >
        <span className="thread-row-title truncate">
          {running ? <ShimmerText>{title}</ShimmerText> : title}
        </span>
        <span className="thread-row-ws truncate">{thread.workspaceLabel}</span>
      </button>
      {thread.updatedAt && (
        <span className="row-meta">{formatRelativeTime(thread.updatedAt)}</span>
      )}
      <span className="row-actions">
        <Menu>
          <Tooltip content="Conversation options" side="top">
            <MenuTrigger asChild>
              <Button icon size="xs" aria-label="Conversation options">
                <Codicon name="ellipsis" />
              </Button>
            </MenuTrigger>
          </Tooltip>
          <MenuContent align="start" side="right">
            <MenuItem data-danger="" onSelect={() => onRequestDelete(thread)}>
              <Codicon name="trash" />
              <span className="row-label">Delete conversation</span>
            </MenuItem>
          </MenuContent>
        </Menu>
      </span>
    </div>
  );
});

function ThreadList() {
  const { data: threads = [] } = useThreadsQuery();
  const currentThreadId = useChatStore((s) => s.currentThreadId);
  const deleteThread = useChatStore((s) => s.deleteThread);
  const view = useShell((s) => s.view);
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const [query, setQuery] = useState("");
  const [pendingDelete, setPendingDelete] = useState<ThreadSummaryDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  useMinuteTick(sidebarOpen);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.workspaceLabel.toLowerCase().includes(q),
    );
  }, [threads, query]);

  const confirmDelete = async () => {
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
  };

  return (
    <>
      <div className="side-search">
        <Codicon name="search" />
        <input
          type="search"
          className="side-search-input"
          placeholder="Search threads…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search threads"
        />
        {query && (
          <IconButton size="xs" label="Clear search" onClick={() => setQuery("")}>
            <Codicon name="close" />
          </IconButton>
        )}
      </div>
      <div className="side-scroll">
        <div className="side-section">
          <span>Threads</span>
        </div>
        <nav className="side-list" aria-label="Threads">
          {filtered.length === 0 && (
            <p className="side-empty">
              {query.trim() ? "No matching threads" : "No conversations yet"}
            </p>
          )}
          {filtered.map((thread) => (
            <ThreadRow
              key={thread.id}
              thread={thread}
              active={view === "chat" && thread.id === currentThreadId}
              onRequestDelete={(t) => {
                setDeleteErr(null);
                setPendingDelete(t);
              }}
            />
          ))}
        </nav>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next && !deleting) {
            setPendingDelete(null);
            setDeleteErr(null);
          }
        }}
        title="Delete conversation?"
        description="This permanently deletes this conversation and its history. This action can't be undone."
        confirmLabel="Delete"
        pending={deleting}
        error={deleteErr}
        onConfirm={confirmDelete}
      />
    </>
  );
}

function Usage() {
  const { data: budget } = useBudgetQuery();
  if (!budget) return null;
  const pct = budget.limitUsd > 0 ? Math.min(100, Math.max(0, (budget.spentUsd / budget.limitUsd) * 100)) : 0;
  const level = pct >= 90 ? "danger" : pct >= 75 ? "warn" : undefined;
  return (
    <Tooltip
      content={`${formatUsd(budget.spentUsd)} spent of ${formatUsd(budget.limitUsd)} (${Math.round(pct)}%)`}
      side="top"
    >
      <div className="usage" data-level={level}>
        <div className="usage-top">
          <span>Usage this month</span>
          <span>
            {budget.limitUsd > 0 ? `${formatUsd(budget.spentUsd)} / ${formatUsd(budget.limitUsd)}` : formatUsd(budget.spentUsd)}
          </span>
        </div>
        <ProgressPrimitive.Root className="usage-track" value={Math.round(pct)} max={100}>
          <ProgressPrimitive.Indicator className="usage-fill" style={{ transform: `scaleX(${pct / 100})` }} />
        </ProgressPrimitive.Root>
        {budget.exceeded && <span className="usage-blocked">Usage limit reached</span>}
      </div>
    </Tooltip>
  );
}

function Account() {
  const user = useAuthStore((s) => s.user);
  const openAccount = useAccountDialog((s) => s.setOpen);
  const subtitle = user?.email ?? "Signed in";

  return (
    <button
      type="button"
      className="account account-clickable"
      onClick={() => openAccount(true)}
      aria-label="Account settings"
    >
      <Avatar src={user?.avatarUrl} fallback={user?.initial ?? "?"} />
      <span className="account-text">
        <span className="account-name truncate">{user?.displayName ?? "You"}</span>
        <span className="account-mail truncate">{subtitle}</span>
      </span>
      <Codicon name="chevron-right" className="account-chevron" />
    </button>
  );
}

export function Sidebar() {
  const view = useShell((s) => s.view);
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const setView = useShell((s) => s.setView);
  const newChat = useChatStore((s) => s.newChat);

  return (
    <aside
      className="side"
      data-open={sidebarOpen || undefined}
      aria-hidden={!sidebarOpen || undefined}
      inert={!sidebarOpen}
    >
      <div className="side-body">
        <Button
          variant="subtle"
          block
          className="side-new-btn"
          onClick={() => {
            newChat();
            showChat();
          }}
        >
          <Codicon name="add" />
          <span>New conversation</span>
        </Button>
        <nav className="side-nav" aria-label="Views">
          <button
            type="button"
            className="row"
            data-active={view === "integrations"}
            onClick={() => {
              const nextView = view === "integrations" ? "chat" : "integrations";
              setView(nextView);
              if (useShell.getState().viewportClass === "compact") {
                useShell.getState().setSidebarOpen(false);
              }
            }}
          >
            <Codicon name="extensions" />
            <span className="row-label">Integrations</span>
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
