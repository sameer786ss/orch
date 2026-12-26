import { TextClassContext } from '@/components/ui/text';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';
import { Pressable } from 'react-native';

const buttonVariants = cva(
  'shrink-0 flex-row items-center justify-center gap-2 rounded-full',
  {
    variants: {
      variant: {
        default: 'bg-primary active:bg-primary/90',
        destructive: 'bg-destructive active:bg-destructive/90',
        outline: 'border-border bg-background active:bg-accent border',
        secondary: 'bg-secondary active:bg-secondary/80',
        tonal: 'bg-primary-container active:bg-primary-container/85',
        inverse: 'bg-inverse active:bg-inverse/90',
        ghost: 'active:bg-accent',
        link: '',
      },
      size: {
        default: 'h-10 px-4 py-2',
        xs: 'h-8 gap-1.5 px-3',
        sm: 'h-9 gap-1.5 px-3.5',
        lg: 'h-12 px-6',
        fab: 'h-13 gap-2 rounded-2xl px-4.5 shadow-lg',
        icon: 'h-10 w-10',
        'icon-sm': 'h-9 w-9',
        'icon-xs': 'h-8 w-8',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

const buttonTextVariants = cva('text-foreground text-sm font-medium', {
  variants: {
    variant: {
      default: 'text-primary-foreground',
      destructive: 'text-destructive-foreground',
      outline: 'text-foreground',
      secondary: 'text-secondary-foreground',
      tonal: 'text-primary-container-foreground',
      inverse: 'text-inverse-foreground',
      ghost: 'text-foreground',
      link: 'text-primary',
    },
    size: {
      default: '',
      xs: 'text-xs font-semibold',
      sm: '',
      lg: 'text-base font-semibold',
      fab: 'text-sm font-semibold',
      icon: '',
      'icon-sm': '',
      'icon-xs': '',
    },
  },
  defaultVariants: {
    variant: 'default',
    size: 'default',
  },
});

type ButtonProps = React.ComponentProps<typeof Pressable> &
  React.RefAttributes<typeof Pressable> &
  VariantProps<typeof buttonVariants>;

function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <TextClassContext.Provider value={buttonTextVariants({ variant, size })}>
      <Pressable
        className={cn(props.disabled && 'opacity-50', buttonVariants({ variant, size }), className)}
        role="button"
        {...props}
      />
    </TextClassContext.Provider>
  );
}

export { Button, buttonTextVariants, buttonVariants };
export type { ButtonProps };
