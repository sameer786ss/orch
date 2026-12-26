import React, { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';

export function SnackbarHost({
  message,
  visible,
  onDismiss,
  actionLabel,
  onAction,
  duration = 3200,
}: {
  message: string | null;
  visible: boolean;
  onDismiss: () => void;
  actionLabel?: string;
  onAction?: () => void;
  duration?: number;
}) {
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!visible || !message) return;
    const t = setTimeout(onDismiss, duration);
    return () => clearTimeout(t);
  }, [visible, message, duration, onDismiss]);

  if (!visible || !message) return null;

  return (
    <Animated.View
      entering={FadeInDown.duration(180)}
      exiting={FadeOutDown.duration(150)}
      pointerEvents="box-none"
      className="absolute right-4 left-4 z-50 items-center"
      style={{ bottom: Math.max(16, insets.bottom + 12) }}
    >
      <View className="bg-inverse w-full max-w-[520px] flex-row items-center gap-3 rounded-xl px-4 py-3 shadow-lg">
        <Text className="text-inverse-foreground flex-1 text-sm">{message}</Text>
        {actionLabel && onAction ? (
          <Button variant="ghost" size="xs" onPress={onAction}>
            <Text className="text-primary font-semibold">{actionLabel}</Text>
          </Button>
        ) : null}
      </View>
    </Animated.View>
  );
}
