import { TextClassContext } from '@/components/ui/text';
import { cn } from '@/lib/utils';
import { cva, type VariantProps } from 'class-variance-authority';
import { View } from 'react-native';

const cardVariants = cva('flex flex-col rounded-3xl', {
  variants: {
    variant: {
      default: 'bg-surface-high',
      card: 'bg-card',
      outline: 'border-input bg-surface-high border',
    },
    padding: {
      default: 'gap-3 p-4',
      compact: 'gap-2.5 p-3.5',
      none: 'gap-0 overflow-hidden p-0',
    },
  },
  defaultVariants: {
    variant: 'default',
    padding: 'default',
  },
});

function Card({
  className,
  variant,
  padding,
  ...props
}: React.ComponentProps<typeof View> &
  React.RefAttributes<View> &
  VariantProps<typeof cardVariants>) {
  return (
    <TextClassContext.Provider value="text-card-foreground">
      <View className={cn(cardVariants({ variant, padding }), className)} {...props} />
    </TextClassContext.Provider>
  );
}

export { Card };
