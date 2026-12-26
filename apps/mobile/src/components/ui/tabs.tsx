import { TextClassContext } from '@/components/ui/text';
import { cn } from '@/lib/utils';
import * as TabsPrimitive from '@rn-primitives/tabs';

function Tabs({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root className={cn('flex flex-col gap-2', className)} {...props} />;
}

function TabsList({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      className={cn(
        'bg-surface-high border-border flex h-11 w-full flex-row items-center justify-center rounded-full border p-1',
        className
      )}
      {...props}
    />
  );
}

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  const { value } = TabsPrimitive.useRootContext();
  const active = props.value === value;
  return (
    <TextClassContext.Provider
      value={cn(
        'text-xs font-medium',
        active ? 'text-foreground' : 'text-muted-foreground'
      )}>
      <TabsPrimitive.Trigger
        className={cn(
          'flex-1 flex-row items-center justify-center gap-1.5 rounded-full py-1.5',
          props.disabled && 'opacity-50',
          active && 'bg-primary-container',
          className
        )}
        {...props}
      />
    </TextClassContext.Provider>
  );
}

export { Tabs, TabsList, TabsTrigger };
