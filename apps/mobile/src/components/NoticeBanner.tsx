import { AlertCircle, AlertTriangle, Info, type LucideIcon } from 'lucide-react-native';
import React from 'react';
import { View } from 'react-native';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { cn } from '@/lib/utils';

export function NoticeBanner({
  message,
  tone = 'error',
  icon,
  actionLabel,
  onAction,
  className,
}: {
  message: string;
  tone?: 'error' | 'info' | 'warning';
  icon?: LucideIcon;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}) {
  const variant =
    tone === 'error' ? 'destructive' : tone === 'warning' ? 'warning' : 'default';
  const resolvedIcon =
    icon ?? (tone === 'error' ? AlertCircle : tone === 'warning' ? AlertTriangle : Info);

  return (
    <Alert
      icon={resolvedIcon}
      variant={variant}
      className={cn('flex-row items-center justify-between gap-2', className)}
    >
      <View className="flex-1">
        <AlertDescription>{message}</AlertDescription>
      </View>
      {actionLabel && onAction ? (
        <Button variant="ghost" size="xs" onPress={onAction}>
          <Text className="text-primary font-semibold">{actionLabel}</Text>
        </Button>
      ) : null}
    </Alert>
  );
}
