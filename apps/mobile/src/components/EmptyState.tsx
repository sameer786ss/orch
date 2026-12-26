import type { LucideIcon } from 'lucide-react-native';
import React from 'react';
import { View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';

export function EmptyState({
  title,
  subtitle,
  icon,
  actionLabel,
  onAction,
  className,
}: {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}) {
  return (
    <View className={cn('flex-1 items-center justify-center gap-2.5 px-8 py-9', className)}>
      {icon ? (
        <View className="bg-surface-high mb-1 size-13 items-center justify-center rounded-full">
          <Icon as={icon} className="text-muted-foreground size-6" />
        </View>
      ) : null}
      <Text className="text-foreground text-center text-base font-semibold">{title}</Text>
      {subtitle ? (
        <Text className="text-muted-foreground text-center text-sm leading-5">
          {subtitle}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <Button variant="secondary" size="sm" onPress={onAction} className="mt-1.5 rounded-full">
          <Text>{actionLabel}</Text>
        </Button>
      ) : null}
    </View>
  );
}
