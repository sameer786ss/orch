import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cx, notifyOverlayChange } from "../../lib/utils";
import { Alert } from "./Alert";
import { Button, IconButton } from "./Button";
import { Icon } from "./Icon";
import { LoadingSpinner } from "./Shimmer";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  bare?: boolean;
  className?: string;
  role?: "dialog" | "alertdialog";
  closedBy?: "any" | "closerequest" | "none";
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  children: ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  subtitle,
  bare = false,
  className,
  role,
  closedBy = "any",
  ariaLabelledBy,
  ariaDescribedBy,
  children,
}: DialogProps) {
  const [visible, setVisible] = useState(open);
  const shouldRender = open || visible;

  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const labelledBy = ariaLabelledBy ?? titleId;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !shouldRender) return;
    if (open) {
      if (!visible) setVisible(true);
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
    notifyOverlayChange();
  }, [open, visible, shouldRender]);

  useEffect(() => {
    const el = ref.current;
    if (open || !visible || !el) return;
    let cancelled = false;
    void Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => {
      if (!cancelled) {
        setVisible(false);
        notifyOverlayChange();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, visible]);

  if (!shouldRender) return null;

  return (
    <dialog
      ref={ref}
      role={role}
      className={cx("dialog", className)}
      closedby={closedBy}
      aria-labelledby={labelledBy}
      aria-describedby={ariaDescribedBy}
      onCancel={(e) => {
        if (closedBy === "none") e.preventDefault();
      }}
      onClose={() => {
        notifyOverlayChange();
        if (open) onOpenChange(false);
      }}
    >
      {bare ? (
        <h2 id={titleId} className="sr-only">
          {title}
        </h2>
      ) : (
        <div className="dialog-head">
          <div className="dialog-titles">
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p className="dialog-sub">{subtitle}</p>}
          </div>
          <IconButton label="Close" size="sm" onClick={() => onOpenChange(false)}>
            <Icon name="x" />
          </IconButton>
        </div>
      )}
      {children}
    </dialog>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  pending?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  pending = false,
  error,
  onConfirm,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
      title={title}
      bare
      role="alertdialog"
      closedBy={pending ? "none" : "closerequest"}
      ariaLabelledBy={titleId}
      ariaDescribedBy={descId}
      className="dialog-sm"
    >
      <div className="dialog-head">
        <span className="dialog-icon" data-tone="danger" aria-hidden="true">
          <Icon name="alert" />
        </span>
        <div className="dialog-titles">
          <h2 id={titleId}>{title}</h2>
        </div>
      </div>
      <div className="dialog-body">
        <p id={descId} className="dialog-copy">
          {description}
        </p>
        {error && <Alert message={error} />}
      </div>
      <div className="dialog-foot">
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button size="sm" variant="danger" disabled={pending} onClick={() => void onConfirm()}>
          {pending && <LoadingSpinner />}
          <span>{confirmLabel}</span>
        </Button>
      </div>
    </Dialog>
  );
}
