import { Trash2 } from 'lucide-react-native';
import React, { useEffect, useRef } from 'react';
import { Text } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { PressableFeedback } from 'heroui-native';
import { Icon } from '@/components/Icon';

export function SwipeToDeleteRow({
  itemKey,
  enabled = true,
  borderRadius = 14,
  onDelete,
  children,
}: {
  itemKey?: string;
  enabled?: boolean;
  borderRadius?: number;
  onDelete: () => void;
  children: React.ReactNode;
}) {
  const swipeableRef =
    useRef<React.ComponentRef<typeof ReanimatedSwipeable>>(null);

  useEffect(() => {
    swipeableRef.current?.close();
  }, [itemKey]);

  useEffect(() => {
    if (!enabled) {
      swipeableRef.current?.close();
    }
  }, [enabled]);

  if (!enabled) {
    return <>{children}</>;
  }

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      overshootRight={false}
      friction={1.5}
      rightThreshold={38}
      dragOffsetFromLeft={9999}
      dragOffsetFromRight={-18}
      containerStyle={{ borderRadius, overflow: 'hidden' }}
      renderRightActions={(_progress, _drag, swipeable) => (
        <PressableFeedback
          onPress={() => {
            swipeable.close();
            onDelete();
          }}
          accessibilityRole="button"
          accessibilityLabel="Delete"
          className="bg-danger-soft h-full w-21 items-center justify-center gap-0.5"
        >
          <Icon as={Trash2} className="text-danger-soft-foreground size-5" />
          <Text className="text-danger-soft-foreground text-xs font-medium">
            Delete
          </Text>
        </PressableFeedback>
      )}
    >
      {children}
    </ReanimatedSwipeable>
  );
}
