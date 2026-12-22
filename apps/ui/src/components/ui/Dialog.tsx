import type { ReactNode } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { AlertDialog as AlertDialogPrimitive, Dialog as DialogPrimitive } from "radix-ui";
import { MOTION_DIALOG, MOTION_FAST } from "../../lib/motion";
import { cx } from "../../lib/utils";
import { Alert } from "./Alert";
import { Button, IconButton } from "./Button";
import { Codicon, type CodiconName } from "./Codicon";
import { LoadingSpinner } from "./Shimmer";
import { OverlayPresence } from "./overlay";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  subtitle?: string;
  icon?: CodiconName;
  iconNode?: ReactNode;
  className?: string;
  onOpenAutoFocus?: (event: Event) => void;
  children: ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  subtitle,
  icon,
  iconNode,
  className,
  onOpenAutoFocus,
  children,
}: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open && (
          <DialogPrimitive.Portal key="dialog-portal" forceMount>
            <DialogPrimitive.Overlay asChild forceMount>
              <m.div
                className="scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={MOTION_FAST}
              />
            </DialogPrimitive.Overlay>
            <div className="dialog-wrap">
              <DialogPrimitive.Content
                asChild
                forceMount
                aria-describedby={undefined}
                onOpenAutoFocus={(event) => {
                  onOpenAutoFocus?.(event);
                  if (event.defaultPrevented) return;
                  const host = event.currentTarget as HTMLElement | null;
                  const active = document.activeElement;
                  if (host && active && host.contains(active) && active !== host) return;
                  event.preventDefault();
                  host?.focus();
                }}
              >
                <m.div
                  tabIndex={-1}
                  className={cx("dialog", className)}
                  initial={{ opacity: 0, scale: 0.97, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, y: 4 }}
                  transition={MOTION_DIALOG}
                >
                  <OverlayPresence />
                  <div className="dialog-head">
                    <div className="dialog-head-main">
                      {(iconNode || icon) && (
                        <span className="dialog-icon" aria-hidden="true">
                          {iconNode ?? (icon ? <Codicon name={icon} /> : null)}
                        </span>
                      )}
                      <div className="dialog-titles">
                        {title && <DialogPrimitive.Title>{title}</DialogPrimitive.Title>}
                        {subtitle && <p className="dialog-sub">{subtitle}</p>}
                      </div>
                    </div>
                    <DialogPrimitive.Close asChild>
                      <IconButton label="Close" size="sm">
                        <Codicon name="close" />
                      </IconButton>
                    </DialogPrimitive.Close>
                  </div>
                  {children}
                </m.div>
              </DialogPrimitive.Content>
            </div>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </DialogPrimitive.Root>
  );
}

interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "primary";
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
  cancelLabel = "Cancel",
  variant = "danger",
  pending = false,
  error,
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <AnimatePresence>
        {open && (
          <AlertDialogPrimitive.Portal key="alert-dialog-portal" forceMount>
            <AlertDialogPrimitive.Overlay asChild forceMount>
              <m.div
                className="scrim"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={MOTION_FAST}
              />
            </AlertDialogPrimitive.Overlay>
            <div className="dialog-wrap">
              <AlertDialogPrimitive.Content
                asChild
                forceMount
                onEscapeKeyDown={pending ? (e) => e.preventDefault() : undefined}
              >
                <m.div
                  className="dialog"
                  data-size="sm"
                  initial={{ opacity: 0, scale: 0.97, y: 8 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.98, y: 4 }}
                  transition={MOTION_DIALOG}
                >
                  <OverlayPresence />
                  <div className="dialog-head">
                    <div className="dialog-head-main">
                      <span className="dialog-icon" data-tone={variant} aria-hidden="true">
                        <Codicon name={variant === "danger" ? "warning" : "check"} />
                      </span>
                      <div className="dialog-titles">
                        <AlertDialogPrimitive.Title>{title}</AlertDialogPrimitive.Title>
                      </div>
                    </div>
                  </div>
                  <div className="dialog-body">
                    <AlertDialogPrimitive.Description className="dialog-copy">{description}</AlertDialogPrimitive.Description>
                    {error && <Alert message={error} />}
                  </div>
                  <div className="dialog-foot">
                    <AlertDialogPrimitive.Cancel asChild>
                      <Button size="sm" variant="subtle" disabled={pending}>
                        {cancelLabel}
                      </Button>
                    </AlertDialogPrimitive.Cancel>
                    <AlertDialogPrimitive.Action asChild>
                      <Button
                        size="sm"
                        variant={variant}
                        className={variant === "danger" ? "btn-danger-solid" : undefined}
                        disabled={pending}
                        onClick={(e) => {
                          e.preventDefault();
                          void onConfirm();
                        }}
                      >
                        {pending && <LoadingSpinner />}
                        <span>{confirmLabel}</span>
                      </Button>
                    </AlertDialogPrimitive.Action>
                  </div>
                </m.div>
              </AlertDialogPrimitive.Content>
            </div>
          </AlertDialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </AlertDialogPrimitive.Root>
  );
}
