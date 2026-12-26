import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { cn } from '@/lib/utils';

export function CenteredLoader({
  size = 28,
  colorClassName = 'text-primary',
  className,
}: {
  size?: number;
  colorClassName?: string;
  className?: string;
}) {
  return (
    <View className={cn('flex-1 items-center justify-center p-6', className)}>
      <ActivityIndicator size={size} colorClassName={colorClassName} animating />
    </View>
  );
}

export function StatusDot({
  colorClassName = 'bg-primary',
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
  return (
    <View
      className="items-center justify-center"
      style={{ width: size, height: size }}
    >
      {running ? (
        <ActivityIndicator size={size - 2} colorClassName={colorClassName} animating />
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
