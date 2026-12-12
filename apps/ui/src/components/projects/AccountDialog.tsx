import { create } from "zustand";
import { Progress as ProgressPrimitive } from "radix-ui";
import { useAuthStore } from "../../lib/auth";
import { useChatStore } from "../../lib/store";
import { formatUsd } from "../../lib/utils";
import { formatBudgetResetDate } from "../../lib/viewTypes";
import { Avatar } from "../common/Avatar";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Dialog } from "../ui/Dialog";

export const useAccountDialog = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

export function AccountDialog() {
  const open = useAccountDialog((s) => s.open);
  const setOpen = useAccountDialog((s) => s.setOpen);
  const user = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);
  const budget = useChatStore((s) => s.budget);
  const ratio = budget && budget.limitUsd > 0 ? Math.min(1, Math.max(0, budget.spentUsd / budget.limitUsd)) : 0;
  const pct = Math.round(ratio * 100);
  const level = pct >= 90 ? "danger" : pct >= 75 ? "warn" : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Account"
      subtitle="Manage your profile and monthly workspace usage."
    >
      <div className="dialog-body">
        <div className="account-card">
          <Avatar src={user?.avatarUrl} fallback={user?.initial ?? "?"} />
          <span className="account-text">
            <span className="account-name truncate">{user?.displayName ?? "You"}</span>
            <span className="account-mail truncate">{user?.email ?? "Signed in"}</span>
          </span>
          <span className="badge" data-tone="ok">
            <Codicon name="check" />
            <span>Active</span>
          </span>
        </div>

        {budget && (
          <div className="usage usage-dialog" data-level={level}>
            <div className="usage-top">
              <span>Usage this month</span>
              <span>
                {budget.limitUsd > 0
                  ? `${formatUsd(budget.spentUsd)} / ${formatUsd(budget.limitUsd)}`
                  : formatUsd(budget.spentUsd)}
              </span>
            </div>
            <ProgressPrimitive.Root className="usage-track" value={pct} max={100}>
              <ProgressPrimitive.Indicator className="usage-fill" style={{ transform: `scaleX(${ratio})` }} />
            </ProgressPrimitive.Root>
            <div className="usage-meta">
              <span>{pct}% of limit used</span>
              <span>Resets {formatBudgetResetDate(budget.monthStart)}</span>
            </div>
          </div>
        )}
      </div>
      <div className="dialog-foot dialog-foot-split">
        <Button
          variant="danger"
          onClick={() => {
            setOpen(false);
            void signOut();
          }}
        >
          <Codicon name="sign-out" />
          <span>Sign out</span>
        </Button>
        <Button variant="subtle" onClick={() => setOpen(false)}>
          Done
        </Button>
      </div>
    </Dialog>
  );
}
