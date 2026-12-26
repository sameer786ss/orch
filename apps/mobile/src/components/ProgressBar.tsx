import React from 'react';
import { View, type ViewProps } from 'react-native';
import Animated, {
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useDerivedValue,
  withSpring,
} from 'react-native-reanimated';
import { cn } from '@/lib/utils';

export function ProgressBar({
  className,
  value = 0,
  indicatorClassName,
  ...props
}: ViewProps & {
  value?: number;
  indicatorClassName?: string;
}) {
  const progress = useDerivedValue(() => value ?? 0);

  const indicatorStyle = useAnimatedStyle(() => ({
    width: withSpring(
      `${interpolate(progress.value, [0, 100], [1, 100], Extrapolation.CLAMP)}%`,
      { overshootClamping: true },
    ),
  }));

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityValue={{ min: 0, max: 100, now: Math.round(value) }}
      className={cn('bg-accent-soft relative h-2 w-full overflow-hidden rounded-full', className)}
      {...props}
    >
      <Animated.View
        style={indicatorStyle}
        className={cn('bg-accent h-full rounded-full', indicatorClassName)}
      />
    </View>
  );
}
