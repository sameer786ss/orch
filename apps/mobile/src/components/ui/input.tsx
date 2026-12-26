import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';
import { TextInput } from 'react-native';

const inputVariants = cva('text-foreground min-w-0 text-base leading-5', {
  variants: {
    variant: {
      default:
        'border-input bg-surface-high flex h-11 w-full flex-row items-center rounded-xl border px-3.5 py-2',
      unstyled: 'flex-1',
    },
  },
  defaultVariants: {
    variant: 'default',
  },
});

function Input({
  className,
  placeholderClassName,
  variant,
  ...props
}: React.ComponentProps<typeof TextInput> &
  React.RefAttributes<TextInput> &
  VariantProps<typeof inputVariants> & {
    placeholderClassName?: string;
  }) {
  return (
    <TextInput
      placeholderTextColorClassName={cn('text-muted-foreground', placeholderClassName)}
      cursorColorClassName="text-primary"
      className={cn(
        inputVariants({ variant }),
        props.editable === false && 'opacity-50',
        className
      )}
      {...props}
    />
  );
}

export { Input };
