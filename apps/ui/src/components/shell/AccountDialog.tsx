import { useState } from "react";
import { create } from "zustand";
import { useAuthStore } from "../../lib/auth";
import { registerWebPush } from "../../lib/push";
import { runtime } from "../../lib/runtime";
import { useDeleteToolPolicyMutation, useToolPoliciesQuery } from "../../lib/store";
import { errorMessage } from "../../lib/transport";
import { formatBudgetResetDate, formatUsd } from "../../lib/utils";
import { useBootstrapQuery, useBudgetQuery } from "../../lib/workspaces";
import { Avatar } from "../common/Avatar";
import { Alert } from "../ui/Alert";
import { Button, IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Dialog } from "../ui/Dialog";

export const useAccountDialog = create<{ open: boolean; setOpen: (v: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function AccountDialog() {
  const open = useAccountDialog((s) => s.open);
  const setOpen = useAccountDialog((s) => s.setOpen);
  const user = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const { data: bootstrap } = useBootstrapQuery();
  const { data: budget } = useBudgetQuery();
  const { data: policies = [] } = useToolPoliciesQuery(open);
  const deletePolicy = useDeleteToolPolicyMutation();
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | null>(() =>
    typeof Notification !== "undefined" ? Notification.permission : null,
  );

  const limit = budget?.limitUsd ?? 0;
  const spent = budget?.spentUsd ?? 0;
  const remaining = budget?.remainingUsd ?? Math.max(0, limit - spent);
  const pct = limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : 0;

  return (
    <Dialog open={open} onOpenChange={setOpen} title="Account">
      <div className="dialog-body">
        <div className="account-card">
          <Avatar src={user?.avatarUrl} fallback={user?.initial ?? "?"} />
          <div className="account-card-text">
            <strong>{user?.displayName ?? "You"}</strong>
            <span>{user?.email ?? "Signed in"}</span>
          </div>
          <Button
            size="sm"
            variant="subtle"
            onClick={() => {
              setOpen(false);
              void signOut();
            }}
          >
            <Codicon name="sign-out" />
            <span>Sign out</span>
          </Button>
        </div>

        {budget && (
          <div className="account-section">
            <div className="account-row">
              <span>Monthly usage</span>
              <span className="account-mono">
                {formatUsd(spent)} / {formatUsd(limit)} ({pct}%)
              </span>
            </div>
            <div className="account-row">
              <span>Remaining</span>
              <span className="account-mono">
                {formatUsd(remaining)} · resets {formatBudgetResetDate(budget.monthStart)}
              </span>
            </div>
          </div>
        )}

        {policies.length > 0 && (
          <div className="account-section">
            <div className="account-row">
              <span>Saved tool rules</span>
              <span className="account-mono">{policies.length}</span>
            </div>
            {deletePolicy.isError && <Alert message={errorMessage(deletePolicy.error)} />}
            <div className="policy-list">
              {policies.map((p) => (
                <div key={p.id} className="policy-row">
                  <span className="policy-pattern truncate" title={`${p.toolName}: ${p.pattern}`}>
                    {`${p.pattern}${p.scope === "workspace" ? " (workspace)" : ""}`}
                  </span>
                  <IconButton
                    size="xs"
                    label="Remove rule"
                    disabled={deletePolicy.isPending}
                    onClick={() => void deletePolicy.mutate(p.id)}
                  >
                    <Codicon name="trash" />
                  </IconButton>
                </div>
              ))}
            </div>
          </div>
        )}

        {runtime.kind === "web" && notifPerm !== null && (
          <div className="account-section">
            <div className="account-row">
              <span>Browser notifications</span>
              {notifPerm === "default" && bootstrap?.vapidPublicKey ? (
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() =>
                    void registerWebPush(bootstrap.vapidPublicKey, { prompt: true }).then((next) => {
                      if (next) setNotifPerm(next);
                    })
                  }
                >
                  Enable
                </Button>
              ) : (
                <span className="account-mono">{notifPerm}</span>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
