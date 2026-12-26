import { Icon } from '@/components/ui/icon';
import { Text, TextClassContext } from '@/components/ui/text';
import { cn } from '@/lib/utils';
import type { LucideIcon } from 'lucide-react-native';
import * as React from 'react';
import { View } from 'react-native';

function Alert({
  className,
  variant = 'default',
  children,
  icon,
  iconClassName,
  ...props
}: React.ComponentProps<typeof View> &
  React.RefAttributes<View> & {
    icon: LucideIcon;
    variant?: 'default' | 'destructive' | 'warning';
    iconClassName?: string;
  }) {
  const toneText =
    variant === 'destructive'
      ? 'text-destructive-container-foreground'
      : variant === 'warning'
        ? 'text-primary-container-foreground'
        : 'text-foreground';

  const toneSurface =
    variant === 'destructive'
      ? 'bg-destructive-container border-destructive/25'
      : variant === 'warning'
        ? 'bg-primary-container border-primary/25'
        : 'bg-surface-high border-border';

  return (
    <TextClassContext.Provider value={cn('text-sm', toneText)}>
      <View
        role="alert"
        className={cn(
          'w-full flex-row items-center gap-2.5 rounded-xl border px-3.5 py-2.5',
          toneSurface,
          className
        )}
        {...props}>
        <Icon as={icon} className={cn('size-4 shrink-0', toneText, iconClassName)} />
        {children}
      </View>
    </TextClassContext.Provider>
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<typeof Text>) {
  return (
    <Text
      className={cn('text-sm leading-snug', className)}
      {...props}
    />
  );
}

export { Alert, AlertDescription };
