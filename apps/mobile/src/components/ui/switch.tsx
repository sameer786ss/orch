import { cn } from '@/lib/utils';
import * as SwitchPrimitives from '@rn-primitives/switch';

function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitives.Root>) {
  return (
    <SwitchPrimitives.Root
      className={cn(
        'flex h-[1.15rem] w-8 shrink-0 flex-row items-center rounded-full border border-transparent',
        props.checked ? 'bg-primary' : 'bg-input',
        props.disabled && 'opacity-50',
        className
      )}
      {...props}>
      <SwitchPrimitives.Thumb
        className={cn(
          'size-4 rounded-full',
          props.checked
            ? 'bg-primary-foreground translate-x-3.5'
            : 'bg-background translate-x-0'
        )}
      />
    </SwitchPrimitives.Root>
  );
}

export { Switch };
