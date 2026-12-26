import React from 'react';
import { Modal, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Button, Dialog } from 'heroui-native';
import { create } from 'zustand';

interface ConfirmDialogOptions {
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
    <Modal
      visible={Boolean(current)}
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType="fade"
      onRequestClose={close}
    >
      <GestureHandlerRootView className="flex-1">
        <Dialog
          isOpen={Boolean(current)}
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          {current ? (
            <View className="flex-1 items-center justify-center p-5">
              <Dialog.Overlay />
              <Dialog.Content className="w-full max-w-sm gap-4">
                <View className="gap-1.5">
                  <Dialog.Title>{current.title}</Dialog.Title>
                  <Dialog.Description>{current.description}</Dialog.Description>
                </View>
                <View className="flex-row justify-end gap-2">
                  <Button variant="outline" size="sm" onPress={close}>
                    {current.cancelLabel ?? 'Cancel'}
                  </Button>
                  <Button
                    variant={current.destructive ? 'danger' : 'primary'}
                    size="sm"
                    onPress={() => {
                      const action = current.onConfirm;
                      close();
                      action();
                    }}
                  >
                    {current.confirmLabel ?? 'Confirm'}
                  </Button>
                </View>
              </Dialog.Content>
            </View>
          ) : null}
        </Dialog>
      </GestureHandlerRootView>
    </Modal>
  );
}
