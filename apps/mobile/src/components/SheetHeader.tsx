import React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';

export function SheetHeader({
  title,
  subtitle,
  trailing,
  className,
}: {
  title: string;
  subtitle?: string;
  trailing?: React.ReactNode;
  className?: string;
}) {
  return (
    <View
      className={cn(
        'flex-row items-center justify-between gap-3 px-5 pt-3.5 pb-3',
        className
      )}
    >
      <View className="flex-1 gap-0.5">
        <Text numberOfLines={1} className="text-foreground text-xl font-semibold">
          {title}
        </Text>
        {subtitle ? (
          <Text numberOfLines={2} className="text-muted-foreground text-xs">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}
