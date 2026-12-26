import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Spinner, useThemeColor } from 'heroui-native';
import { cn } from '@/lib/utils';

export function CenteredLoader({
  size = 'lg',
  colorClassName,
  className,
}: {
  size?: 'sm' | 'md' | 'lg' | number;
  colorClassName?: string;
  className?: string;
}) {
  const accentColor = useThemeColor('accent');
  const resolvedSize =
    typeof size === 'number' ? (size <= 18 ? 'sm' : size <= 24 ? 'md' : 'lg') : size;

  return (
    <View className={cn('flex-1 items-center justify-center p-6', className)}>
      {colorClassName ? (
        <ActivityIndicator
          size={typeof size === 'number' ? size : resolvedSize === 'lg' ? 28 : 20}
          colorClassName={colorClassName}
          animating
        />
      ) : (
        <Spinner size={resolvedSize} color={accentColor} />
      )}
    </View>
  );
}

export function StatusDot({
  colorClassName = 'bg-accent',
  size = 8,
  className,
}: {
  colorClassName?: string;
  size?: number;
  className?: string;
}) {
  return (
    <View
      className={cn('rounded-full', colorClassName, className)}
      style={{ width: size, height: size }}
    />
  );
}

export function RunStatusIndicator({
  running,
  colorClassName,
  size = 18,
}: {
  running: boolean;
  colorClassName: string;
  size?: number;
}) {
  const accentColor = useThemeColor('accent');

  return (
    <View
      className="items-center justify-center"
      style={{ width: size, height: size }}
    >
      {running ? (
        <Spinner size="sm" color={colorClassName.includes('accent') ? accentColor : 'default'} />
      ) : (
        <View
          className={cn('size-2 rounded-full', colorClassName.replace(/^text-/, 'bg-'))}
        />
      )}
    </View>
  );
}

export function useIntervalTick(active: boolean, intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}
