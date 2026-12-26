import { Trash2 } from 'lucide-react-native';
import React, { useEffect, useRef } from 'react';
import { Pressable } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';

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
        <Pressable
          onPress={() => {
            swipeable.close();
            onDelete();
          }}
          accessibilityRole="button"
          accessibilityLabel="Delete"
          className="bg-destructive-container h-full w-21 items-center justify-center gap-0.5 active:opacity-85"
        >
          <Icon as={Trash2} className="text-destructive-container-foreground size-5" />
          <Text className="text-destructive-container-foreground text-xs font-medium">
            Delete
          </Text>
        </Pressable>
      )}
    >
      {children}
    </ReanimatedSwipeable>
  );
}
