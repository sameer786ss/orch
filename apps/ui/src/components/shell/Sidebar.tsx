import { useState } from "react";
import type { ThreadSummaryDto } from "@orch/api-client";
import { useAuthStore } from "../../lib/auth";
import { useConnectorsQuery } from "../../lib/connectors";
import { isCloudWorkspaceUri } from "../../lib/transport";
import { threadTone, useChatStore, type ThreadTone } from "../../lib/store";
import { formatRelativeTime, formatUsd, useClockNow } from "../../lib/utils";
import {
  useBudgetQuery,
  useThreadsQuery,
  workspaceDisplayName,
} from "../../lib/workspaces";
import { Avatar } from "../common/Avatar";
import { Button } from "../ui/Button";
import { Icon, type IconName } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { Meter, meterLevel } from "../ui/Meter";
import { Orbit, ShimmerText } from "../ui/Shimmer";
import { showChat, useDeleteThread, useSettings, useShell } from "./shellStore";

function ThreadRow({
  thread,
  active,
  tone,
  onDelete,
}: {
  thread: ThreadSummaryDto;
  active: boolean;
  tone: ThreadTone;
  onDelete: (threadId: string) => void;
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
          {tone && (
            <span className="trow-sub truncate">
              {thread.workspaceLabel} · {tone === "run" ? "Running" : "Needs your input"}
            </span>
          )}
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
          <MenuItem data-danger="" onSelect={() => onDelete(thread.id)}>
            <Icon name="trash" />
            <span className="row-label">Delete thread…</span>
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}

interface GroupProps {
  id: string;
  title: string;
  icon?: IconName;
  tone?: ThreadTone;
  items: ThreadSummaryDto[];
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  activeId: string | null;
  onDelete: (threadId: string) => void;
}

function Group({ id, title, icon, tone = null, items, collapsed, onToggle, activeId, onDelete }: GroupProps) {
  if (items.length === 0) return null;
  const open = !collapsed.has(id);
  return (
    <section className="grp" data-tone={tone ?? undefined}>
      <button type="button" className="grp-head" aria-expanded={open} onClick={() => onToggle(id)}>
        {icon && <Icon name={icon} className="grp-icon" />}
        <span className="truncate">{title}</span>
        <Icon name="chev-d" className="chevron" />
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
  const view = useShell((s) => s.view);
  const sidebarOpen = useShell((s) => s.sidebarOpen);
  const requestDelete = useDeleteThread((s) => s.request);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  useClockNow(sidebarOpen, 30_000);

  const needs: ThreadSummaryDto[] = [];
  const running: ThreadSummaryDto[] = [];
  const byWorkspace = new Map<string, { label: string; items: ThreadSummaryDto[] }>();
  for (const t of threads) {
    const tone = threadTone(t);
    if (tone === "needs") needs.push(t);
    else if (tone === "run") running.push(t);
    else {
      let group = byWorkspace.get(t.workspaceUri);
      if (!group) {
        group = {
          label: workspaceDisplayName(t.workspaceUri, t.workspaceLabel),
          items: [],
        };
        byWorkspace.set(t.workspaceUri, group);
      }
      group.items.push(t);
    }
  }
  const groups = { needs, running, byWorkspace: [...byWorkspace] };

  const toggle = (id: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const activeId = view === "chat" ? currentThreadId : null;

  return (
    <div className="side-scroll">
      {threads.length === 0 && <p className="side-empty">No threads yet. Start one above.</p>}
      <Group id="needs" title="Needs you" tone="needs" items={groups.needs} collapsed={collapsed} onToggle={toggle} activeId={activeId} onDelete={requestDelete} />
      <Group id="run" title="Running" tone="run" items={groups.running} collapsed={collapsed} onToggle={toggle} activeId={activeId} onDelete={requestDelete} />
      {groups.byWorkspace.map(([uri, group]) => (
        <Group
          key={uri}
          id={`ws:${uri}`}
          title={group.label}
          icon={isCloudWorkspaceUri(uri) ? "cloud" : "folder"}
          items={group.items}
          collapsed={collapsed}
          onToggle={toggle}
          activeId={activeId}
          onDelete={requestDelete}
        />
      ))}
    </div>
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
    <aside className="side" data-open={sidebarOpen || undefined} inert={!sidebarOpen}>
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
