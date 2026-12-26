import type { LucideIcon } from 'lucide-react-native';
import React from 'react';
import { Alert, Button } from 'heroui-native';
import { Icon } from '@/components/Icon';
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
  const status =
    tone === 'error' ? 'danger' : tone === 'warning' ? 'warning' : 'default';

  return (
    <Alert status={status} className={cn('items-center', className)}>
      <Alert.Indicator>
        {icon ? <Icon as={icon} className="size-4.5" /> : undefined}
      </Alert.Indicator>
      <Alert.Content className="flex-1 flex-row items-center gap-2">
        <Alert.Description className="flex-1">{message}</Alert.Description>
        {actionLabel && onAction ? (
          <Button variant="ghost" size="sm" onPress={onAction}>
            <Button.Label className="text-accent font-semibold">
              {actionLabel}
            </Button.Label>
          </Button>
        ) : null}
      </Alert.Content>
    </Alert>
  );
}
