import { create } from "zustand";
import { LuLogOut } from "react-icons/lu";
import { useAuthStore } from "../../lib/auth";
import { useChatStore } from "../../lib/store";
import { formatUsd } from "../../lib/utils";
import { Avatar } from "../common/Avatar";
import { Button } from "../ui/Button";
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

  return (
    <Dialog open={open} onOpenChange={setOpen} title="Account">
      <div className="dialog-body">
        <div className="account">
          <Avatar src={user?.avatarUrl} fallback={user?.initial ?? "?"} />
          <span className="account-text">
            <span className="account-name truncate">{user?.displayName ?? "You"}</span>
            <span className="account-mail truncate">{user?.email ?? "Signed in"}</span>
          </span>
        </div>

        {budget && (
          <div className="usage">
            <div className="usage-top">
              <span>Usage this {budget.period}</span>
              <span>
                {budget.limitUsd > 0
                  ? `${formatUsd(budget.costUsd)} / ${formatUsd(budget.limitUsd)}`
                  : formatUsd(budget.costUsd)}
              </span>
            </div>
            <div className="usage-track">
              <div
                className="usage-fill"
                style={{
                  transform: `scaleX(${budget.limitUsd > 0 ? Math.min(1, Math.max(0, budget.costUsd / budget.limitUsd)) : 0})`,
                }}
              />
            </div>
            {budget.resetsOn && <span className="usage-reset">Resets {budget.resetsOn}</span>}
          </div>
        )}
      </div>
      <div className="dialog-foot">
        <Button
          variant="subtle"
          onClick={() => {
            setOpen(false);
            void signOut();
          }}
        >
          <LuLogOut />
          <span>Sign out</span>
        </Button>
      </div>
    </Dialog>
  );
}

