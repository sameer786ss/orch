import React from 'react';
import { create } from 'zustand';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { buttonVariants } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';

export interface ConfirmDialogOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
}

interface ConfirmDialogState {
  current: ConfirmDialogOptions | null;
  show: (options: ConfirmDialogOptions) => void;
  close: () => void;
}

const useConfirmDialogStore = create<ConfirmDialogState>((set) => ({
  current: null,
  show: (options) => set({ current: options }),
  close: () => set({ current: null }),
}));

export function showConfirmDialog(options: ConfirmDialogOptions): void {
  useConfirmDialogStore.getState().show(options);
}

export function ConfirmDialogHost() {
  const current = useConfirmDialogStore((s) => s.current);
  const close = useConfirmDialogStore((s) => s.close);

  return (
    <AlertDialog
      open={Boolean(current)}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {current ? (
        <AlertDialogContent className="w-full max-w-sm rounded-2xl bg-popover">
          <AlertDialogHeader>
            <AlertDialogTitle>{current.title}</AlertDialogTitle>
            <AlertDialogDescription>{current.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row justify-end gap-2">
            <AlertDialogCancel onPress={close}>
              <Text>{current.cancelLabel ?? 'Cancel'}</Text>
            </AlertDialogCancel>
            <AlertDialogAction
              className={cn(
                current.destructive && buttonVariants({ variant: 'destructive' })
              )}
              onPress={() => {
                const action = current.onConfirm;
                close();
                action();
              }}
            >
              <Text className={current.destructive ? 'text-destructive-foreground' : undefined}>
                {current.confirmLabel ?? 'Confirm'}
              </Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      ) : null}
    </AlertDialog>
  );
}

export function InlineConfirmDialog({
  open,
  onOpenChange,
  portalHost,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  portalHost?: string;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        portalHost={portalHost}
        className="w-full max-w-sm rounded-2xl bg-popover"
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-row justify-end gap-2">
          <AlertDialogCancel onPress={() => onOpenChange(false)}>
            <Text>{cancelLabel}</Text>
          </AlertDialogCancel>
          <AlertDialogAction
            className={cn(
              destructive && buttonVariants({ variant: 'destructive' })
            )}
            onPress={() => {
              onOpenChange(false);
              onConfirm();
            }}
          >
            <Text className={destructive ? 'text-destructive-foreground' : undefined}>
              {confirmLabel}
            </Text>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
