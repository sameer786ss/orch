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
          'relative w-full rounded-xl border px-3.5 py-2.5',
          toneSurface,
          className
        )}
        {...props}>
        <View className="absolute left-3.5 top-3">
          <Icon as={icon} className={cn('size-4', toneText, iconClassName)} />
        </View>
        {children}
      </View>
    </TextClassContext.Provider>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<typeof Text>) {
  return (
    <Text
      className={cn('mb-1 ml-0.5 min-h-4 pl-6 font-medium leading-none tracking-tight', className)}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<typeof Text>) {
  return (
    <Text
      className={cn('ml-0.5 pl-6 text-sm leading-snug', className)}
      {...props}
    />
  );
}

export { Alert, AlertDescription, AlertTitle };
