import { useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import type { WorkspaceRefDto } from "@orch/api-client";
import { getClientConstants } from "@orch/api-client/pure";
import { useAuthStore } from "../../lib/auth";
import { registerWebPush } from "../../lib/push";
import { runtime } from "../../lib/runtime";
import { useChatStore, useDeleteToolPolicyMutation, useToolPoliciesQuery } from "../../lib/store";
import { errorMessage } from "../../lib/transport";
import { updaterSummary, useUpdaterStore } from "../../lib/updater";
import { formatBudgetResetDate, formatUsd, titleCase } from "../../lib/utils";
import {
  deleteWorkspace,
  isDefaultWorkspace,
  openLocalFolder,
  useBootstrapQuery,
  useBudgetQuery,
  useCurrentWorkspace,
  useThreadsQuery,
  workspaceDisplayName,
} from "../../lib/workspaces";
import { Avatar } from "../common/Avatar";
import { Alert } from "../ui/Alert";
import { Button, IconButton } from "../ui/Button";
import { ConfirmDialog, Dialog } from "../ui/Dialog";
import { Icon, type IconName } from "../ui/Icon";
import { Meter, meterLevel } from "../ui/Meter";
import { LoadingSpinner } from "../ui/Shimmer";
import { useCloudDialog, useSettings, useShell, type SettingsTab, type Theme } from "./shellStore";

const TABS: { id: SettingsTab; icon: IconName; label: string }[] = [
  { id: "account", icon: "user", label: "Account" },
  { id: "workspaces", icon: "folder", label: "Workspaces" },
  { id: "usage", icon: "bolt", label: "Usage" },
  { id: "rules", icon: "shield", label: "Tool rules" },
  ...(runtime.kind === "web" ? [{ id: "notifications" as const, icon: "bell" as const, label: "Notifications" }] : []),
  { id: "appearance", icon: "sun", label: "Appearance" },
  { id: "about", icon: "refresh", label: "About & updates" },
];

function Section({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <section className="set-sec">
      <h3>{title}</h3>
      {desc && <p className="set-desc">{desc}</p>}
      {children}
    </section>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <div className="seg" role="group">
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={value === o} onClick={() => onChange(o)}>
          {titleCase(o)}
        </button>
      ))}
    </div>
  );
}

function AccountSection() {
  const user = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const setOpen = useSettings((s) => s.setOpen);
  return (
    <Section title="Account" desc="Signed in with Google.">
      <div className="set-card">
        <div className="set-row">
          <Avatar src={user?.avatarUrl} fallback={user?.initial ?? "?"} />
          <span className="set-label">
            <b>{user?.displayName ?? "You"}</b>
            <span>{user?.email ?? "Signed in"}</span>
          </span>
          <Button
            size="sm"
            variant="subtle"
            onClick={() => {
              setOpen(false);
              void signOut();
            }}
          >
            <Icon name="signout" />
            <span>Sign out</span>
          </Button>
        </div>
      </div>
    </Section>
  );
}

function WorkspacesSection() {
  const { workspaces } = useCurrentWorkspace();
  const { data: threads = [] } = useThreadsQuery();
  const openCloud = useCloudDialog((s) => s.setOpen);
  const [pendingDelete, setPendingDelete] = useState<WorkspaceRefDto | null>(null);
  const [deleting, startDelete] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const others = workspaces.filter((w) => w.workspaceUri && !isDefaultWorkspace(w.workspaceUri));
  const web = runtime.kind === "web";
  const count = (uri: string) => threads.filter((t) => t.workspaceUri === uri).length;

  return (
    <Section title="Workspaces" desc={web ? "Each cloud workspace runs in its own sandbox." : "Local folders Orch can work in. Removing one keeps your files on disk."}>
      <div className="set-card">
        <div className="set-row">
          <Icon name="folder" />
          <span className="set-label">
            <b>{getClientConstants().defaultWorkspaceLabel}</b>
            <span>Default scratch space</span>
          </span>
        </div>
        {others.map((w) => (
          <div key={w.workspaceUri} className="set-row">
            <Icon name={web ? "cloud" : "folder"} />
            <span className="set-label">
              <b>{w.label}</b>
              <span className="truncate">{w.repoUrl || w.workspaceUri}</span>
            </span>
            <span className="set-value">{count(w.workspaceUri)} threads</span>
            <IconButton size="xs" label={`Remove ${w.label}`} onClick={() => { setError(null); setPendingDelete(w); }}>
              <Icon name="trash" />
            </IconButton>
          </div>
        ))}
      </div>
      {error && !pendingDelete && <Alert message={error} />}
      <div className="set-actions">
        {web ? (
          <Button size="sm" variant="subtle" onClick={() => openCloud(true)}>
            <Icon name="plus" />
            <span>New cloud workspace</span>
          </Button>
        ) : (
          <Button size="sm" variant="subtle" onClick={() => void openLocalFolder(setError)}>
            <Icon name="folder-open" />
            <span>Open local folder…</span>
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next && !deleting) setPendingDelete(null);
        }}
        title="Remove workspace?"
        description={
          web
            ? `This permanently deletes ${pendingDelete?.label ?? "this workspace"}, its threads, tool rules and cloud sandbox. This can't be undone.`
            : `This removes ${pendingDelete?.label ?? "this workspace"} from Orch and deletes its threads and tool rules. Files on disk stay where they are.`
        }
        confirmLabel="Remove"
        pending={deleting}
        error={error}
        onConfirm={() => {
          if (!pendingDelete || deleting) return;
          setError(null);
          const uri = pendingDelete.workspaceUri;
          startDelete(async () => {
            try {
              await deleteWorkspace(uri);
              const chat = useChatStore.getState();
              if (chat.thread?.workspaceUri === uri) chat.newChat();
              setPendingDelete(null);
            } catch (e) {
              setError(errorMessage(e));
            }
          });
        }}
      />
    </Section>
  );
}

function UsageSection() {
  const { data: budget } = useBudgetQuery();
  if (!budget) return <Section title="Usage"><div className="empty"><LoadingSpinner size={20} /></div></Section>;
  const pct = budget.limitUsd > 0 ? (budget.spentUsd / budget.limitUsd) * 100 : 0;
  const remaining = budget.remainingUsd ?? Math.max(0, budget.limitUsd - budget.spentUsd);
  return (
    <Section title="Usage" desc={`Resets ${formatBudgetResetDate(budget.monthStart)}. Runs pause at the limit and resume when it resets.`}>
      <div className="set-card set-usage">
        <span className="set-big">
          {formatUsd(budget.spentUsd)}
          {budget.limitUsd > 0 && <small> of {formatUsd(budget.limitUsd)}</small>}
        </span>
        <Meter value={pct} level={budget.exceeded ? "danger" : meterLevel(pct)} />
        <span className="set-note">{budget.exceeded ? "Usage limit reached." : `${formatUsd(remaining)} remaining this month`}</span>
      </div>
    </Section>
  );
}

function RulesSection() {
  const { data: policies = [], isPending } = useToolPoliciesQuery();
  const deletePolicy = useDeleteToolPolicyMutation();
  return (
    <Section title="Tool rules" desc="Commands you chose to always allow. Orch asks before running anything else.">
      {deletePolicy.isError && <Alert message={errorMessage(deletePolicy.error)} />}
      <div className="set-card">
        {isPending && <div className="empty"><LoadingSpinner size={20} /></div>}
        {!isPending && policies.length === 0 && (
          <div className="set-row">
            <span className="set-label"><span>No saved rules yet. Choose “Always allow” on an approval to add one.</span></span>
          </div>
        )}
        {policies.map((p) => (
          <div key={p.id} className="set-row">
            <Icon name="terminal" />
            <span className="set-label">
              <code className="truncate" title={p.pattern}>{p.pattern === "*" ? "Any command" : p.pattern}</code>
            </span>
            <span className="scope truncate" title={p.workspaceUri}>
              {isDefaultWorkspace(p.workspaceUri) ? "Default workspace" : workspaceDisplayName(p.workspaceUri)}
            </span>
            <IconButton size="xs" label="Remove rule" disabled={deletePolicy.isPending} onClick={() => deletePolicy.mutate(p.id)}>
              <Icon name="trash" />
            </IconButton>
          </div>
        ))}
      </div>
    </Section>
  );
}

const notificationPermListeners = new Set<() => void>();

function subscribeNotificationPerm(cb: () => void): () => void {
  notificationPermListeners.add(cb);
  window.addEventListener("focus", cb);
  return () => {
    notificationPermListeners.delete(cb);
    window.removeEventListener("focus", cb);
  };
}

function getNotificationPermSnapshot(): NotificationPermission {
  return typeof Notification === "undefined" ? "denied" : Notification.permission;
}

function NotificationsSection() {
  const { data: bootstrap } = useBootstrapQuery();
  const perm = useSyncExternalStore(subscribeNotificationPerm, getNotificationPermSnapshot);

  return (
    <Section title="Notifications" desc="Get told when a run needs approval, asks a question or finishes while Orch is in the background.">
      <div className="set-card">
        <div className="set-row">
          <Icon name="bell" />
          <span className="set-label">
            <b>Browser notifications</b>
            <span>{perm === "granted" ? "Allowed in this browser" : perm === "denied" ? "Blocked in browser settings" : "Not enabled yet"}</span>
          </span>
          {perm === "default" && bootstrap?.vapidPublicKey && (
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                void registerWebPush(bootstrap.vapidPublicKey, { prompt: true }).then(() => {
                  for (const cb of notificationPermListeners) cb();
                })
              }
            >
              Enable
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
}

function AppearanceSection() {
  const theme = useShell((s) => s.theme);
  const setTheme = useShell((s) => s.setTheme);
  return (
    <Section title="Appearance" desc="System follows your OS appearance automatically.">
      <div className="set-card">
        <div className="set-row">
          <span className="set-label"><b>Theme</b></span>
          <Seg<Theme> value={theme} options={["system", "dark", "light"]} onChange={setTheme} />
        </div>
      </div>
    </Section>
  );
}

function AboutSection() {
  const status = useUpdaterStore((s) => s.status);
  const version = useUpdaterStore((s) => s.version);
  const percent = useUpdaterStore((s) => s.percent);
  const apply = useUpdaterStore((s) => s.apply);
  const start = useUpdaterStore((s) => s.start);
  const desktop = runtime.supportsUpdater;

  const updateDesc = desktop
    ? runtime.isMac
      ? "Download new macOS releases manually from GitHub."
      : "Desktop updates download in the background."
    : "The web app is always up to date.";

  return (
    <Section title="About & updates" desc={updateDesc}>
      <div className="set-card">
        <div className="set-row">
          <img src="/icon.png" alt="" className="set-logo" />
          <span className="set-label">
            <b>Orch {desktop ? "desktop" : "for web"} {__ORCH_APP_VERSION__}</b>
            {desktop && <span>{updaterSummary(status, version, percent)}</span>}
          </span>
          {desktop && (status === "readyToRestart" || status === "manualUpdate") && (
            <Button size="sm" variant="primary" onClick={() => void apply()}>
              {status === "readyToRestart" ? "Restart to update" : "Download update"}
            </Button>
          )}
          {desktop && status === "failed" && (
            <Button size="sm" variant="subtle" onClick={() => void start()}>
              Retry
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
}

const SECTIONS: Record<SettingsTab, () => ReactNode> = {
  account: AccountSection,
  workspaces: WorkspacesSection,
  usage: UsageSection,
  rules: RulesSection,
  notifications: NotificationsSection,
  appearance: AppearanceSection,
  about: AboutSection,
};

export function SettingsDialog() {
  const open = useSettings((s) => s.open);
  const tab = useSettings((s) => s.tab);
  const setOpen = useSettings((s) => s.setOpen);
  const setTab = useSettings((s) => s.setTab);
  const Body = SECTIONS[tab];
  return (
    <Dialog open={open} onOpenChange={setOpen} title="Settings" bare className="settings">
      <div className="settings-grid">
        <nav className="settings-nav" aria-label="Settings sections">
          <h2>Settings</h2>
          {TABS.map((t) => (
            <button key={t.id} type="button" className="row" data-active={tab === t.id} onClick={() => setTab(t.id)}>
              <Icon name={t.icon} />
              <span className="row-label">{t.label}</span>
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <IconButton size="sm" label="Close" className="settings-close" onClick={() => setOpen(false)}>
            <Icon name="x" />
          </IconButton>
          <Body />
        </div>
      </div>
    </Dialog>
  );
}
