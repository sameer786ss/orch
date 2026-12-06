import type { ReactNode } from "react";
import { AlertDialog as AlertDialogPrimitive, Dialog as DialogPrimitive } from "radix-ui";
import { Button, IconButton } from "./Button";
import { Codicon } from "./Codicon";
import { OverlayPresence } from "./overlay";

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  size?: "sm" | "md";
  className?: string;
  showHeader?: boolean;
  showClose?: boolean;
  preventDismiss?: boolean;
  onOpenAutoFocus?: (event: Event) => void;
  children: ReactNode;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  size = "md",
  className,
  showHeader = true,
  showClose = true,
  preventDismiss = false,
  onOpenAutoFocus,
  children,
}: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="scrim" />
        <DialogPrimitive.Content
          className={className ? `dialog ${className}` : "dialog"}
          data-size={size}
          aria-describedby={undefined}
          onOpenAutoFocus={onOpenAutoFocus}
          onPointerDownOutside={preventDismiss ? (e) => e.preventDefault() : undefined}
          onInteractOutside={preventDismiss ? (e) => e.preventDefault() : undefined}
          onEscapeKeyDown={preventDismiss ? (e) => e.preventDefault() : undefined}
        >
          <OverlayPresence />
          {showHeader && (title || showClose) && (
            <div className="dialog-head">
              {title && <DialogPrimitive.Title>{title}</DialogPrimitive.Title>}
              {showClose && (
                <DialogPrimitive.Close asChild>
                  <IconButton label="Close" size="sm">
                    <Codicon name="close" />
                  </IconButton>
                </DialogPrimitive.Close>
              )}
            </div>
          )}
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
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
  onConfirm,
}: ConfirmDialogProps) {
  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Overlay className="scrim" />
        <AlertDialogPrimitive.Content
          className="dialog"
          data-size="sm"
          onEscapeKeyDown={pending ? (e) => e.preventDefault() : undefined}
        >
          <OverlayPresence />
          <div className="dialog-head">
            <AlertDialogPrimitive.Title>{title}</AlertDialogPrimitive.Title>
            {!pending && (
              <AlertDialogPrimitive.Cancel asChild>
                <IconButton label="Close" size="sm">
                  <Codicon name="close" />
                </IconButton>
              </AlertDialogPrimitive.Cancel>
            )}
          </div>
          <div className="dialog-body">
            <AlertDialogPrimitive.Description className="dialog-copy">{description}</AlertDialogPrimitive.Description>
          </div>
          <div className="dialog-foot">
            <AlertDialogPrimitive.Cancel asChild>
              <Button variant="subtle" disabled={pending}>
                {cancelLabel}
              </Button>
            </AlertDialogPrimitive.Cancel>
            <AlertDialogPrimitive.Action asChild>
              <Button
                variant={variant}
                disabled={pending}
                onClick={(e) => {
                  e.preventDefault();
                  void onConfirm();
                }}
              >
                {pending && <span className="spinner" />}
                <span>{confirmLabel}</span>
              </Button>
            </AlertDialogPrimitive.Action>
          </div>
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
