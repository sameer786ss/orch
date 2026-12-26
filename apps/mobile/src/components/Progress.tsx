import React, { useEffect, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { ActivityIndicator } from 'react-native-paper';
import Animated, {
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Path } from 'react-native-svg';
import { useOrchTheme } from '../theme/theme';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);

export function OrchLoader({
  size = 20,
  color,
  style,
}: {
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <ActivityIndicator
      size={size}
      color={color ?? colors.primary}
      animating
      style={style}
    />
  );
}

export function OrchCenteredLoader({
  size = 28,
  color,
}: {
  size?: number;
  color?: string;
}) {
  return (
    <View style={styles.centered}>
      <OrchLoader size={size} color={color} />
    </View>
  );
}

export function OrchStatusDot({
  color,
  size = 8,
  pulse = false,
  style,
}: {
  color: string;
  size?: number;
  pulse?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const scale = useSharedValue(1);
  const opacity = useSharedValue(0.32);

  useEffect(() => {
    if (!pulse) {
      scale.value = 1;
      opacity.value = 0;
      return;
    }
    scale.value = withRepeat(
      withTiming(2.1, { duration: 1400, easing: Easing.out(Easing.quad) }),
      -1,
      false,
    );
    opacity.value = withRepeat(
      withTiming(0, { duration: 1400, easing: Easing.out(Easing.quad) }),
      -1,
      false,
    );
  }, [pulse, scale, opacity]);

  const haloStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
    opacity: opacity.value,
  }));

  return (
    <View style={[styles.dotContainer, { width: size * 2, height: size * 2 }, style]}>
      {pulse ? (
        <Animated.View
          style={[
            styles.dotHalo,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: color,
            },
            haloStyle,
          ]}
        />
      ) : null}
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function OrchRunStatusIndicator({
  running,
  color,
  halo = true,
  size = 18,
}: {
  running: boolean;
  color: string;
  halo?: boolean;
  size?: number;
}) {
  const outer = size + 6;
  return (
    <View
      style={[
        styles.indicatorBox,
        {
          width: outer,
          height: outer,
          borderRadius: outer / 2,
          backgroundColor: running && halo ? `${color}24` : 'transparent',
        },
      ]}
    >
      {running ? (
        <OrchLoader size={size - 2} color={color} />
      ) : (
        <View
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: color,
          }}
        />
      )}
    </View>
  );
}

export function OrchProgressRing({
  progress,
  size = 40,
  strokeWidth = 3.5,
  color,
  trackColor,
}: {
  progress?: number | null;
  size?: number;
  strokeWidth?: number;
  color?: string;
  trackColor?: string;
}) {
  const { colors } = useOrchTheme();
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const activeColor = color ?? colors.primary;
  const bgColor = trackColor ?? colors.surfaceContainerHighest;

  const spin = useSharedValue(0);
  const clamped =
    progress == null ? null : Math.max(0, Math.min(1, progress));
  const animatedProgress = useSharedValue(clamped ?? 0.28);

  useEffect(() => {
    if (clamped == null) {
      animatedProgress.value = 0.28;
      spin.value = withRepeat(
        withTiming(360, { duration: 1100, easing: Easing.linear }),
        -1,
        false,
      );
      return;
    }
    spin.value = 0;
    animatedProgress.value = withTiming(clamped, {
      duration: 240,
      easing: Easing.out(Easing.cubic),
    });
  }, [animatedProgress, clamped, spin]);

  const spinStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spin.value}deg` }],
  }));

  const animatedCircleProps = useAnimatedProps(() => ({
    strokeDashoffset: circumference * (1 - animatedProgress.value),
  }));

  return (
    <Animated.View style={[{ width: size, height: size }, clamped == null ? spinStyle : undefined]}>
      <Svg width={size} height={size}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={bgColor}
          strokeWidth={strokeWidth}
          fill="none"
        />
        <AnimatedCircle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={activeColor}
          strokeWidth={strokeWidth}
          strokeDasharray={`${circumference} ${circumference}`}
          strokeLinecap="round"
          fill="none"
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          animatedProps={animatedCircleProps}
        />
      </Svg>
    </Animated.View>
  );
}

/**
 * M3 Expressive wavy determinate progress indicator.
 */
export function OrchWavyProgress({
  progress,
  width,
  height = 10,
  color,
  trackColor,
  style,
}: {
  progress: number;
  width?: number;
  height?: number;
  color?: string;
  trackColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const [measuredWidth, setMeasuredWidth] = useState(width ?? 220);
  const effectiveWidth = width ?? measuredWidth;
  const activeColor = color ?? colors.primary;
  const bgColor = trackColor ?? colors.surfaceContainerHighest;
  const clamped = Math.max(0, Math.min(1, progress));
  const fillWidth = effectiveWidth * clamped;
  const midY = height / 2;
  const amplitude = 2.4;
  const wavelength = 18;

  const segments: string[] = [];
  if (fillWidth > 2) {
    segments.push(`M 2 ${midY}`);
    let x = 2;
    let up = true;
    while (x < fillWidth) {
      const nextX = Math.min(fillWidth, x + wavelength / 2);
      const ctrlX = (x + nextX) / 2;
      const ctrlY = up ? midY - amplitude : midY + amplitude;
      segments.push(`Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${nextX.toFixed(1)} ${midY.toFixed(1)}`);
      x = nextX;
      up = !up;
    }
  }

  const trackStart = Math.max(2, fillWidth + 3);
  const hasTrack = trackStart < effectiveWidth - 2;

  return (
    <View
      onLayout={
        width == null
          ? (e) => {
              const next = Math.round(e.nativeEvent.layout.width);
              if (next > 0 && next !== measuredWidth) {
                setMeasuredWidth(next);
              }
            }
          : undefined
      }
      style={[width == null && styles.wavyFill, style]}
    >
      <Svg width={effectiveWidth} height={height}>
        {hasTrack ? (
          <Path
            d={`M ${trackStart} ${midY} L ${effectiveWidth - 2} ${midY}`}
            stroke={bgColor}
            strokeWidth={3}
            strokeLinecap="round"
            fill="none"
          />
        ) : null}
        {segments.length > 1 ? (
          <Path
            d={segments.join(' ')}
            stroke={activeColor}
            strokeWidth={3}
            strokeLinecap="round"
            fill="none"
          />
        ) : null}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  dotContainer: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  dotHalo: {
    position: 'absolute',
  },
  indicatorBox: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  wavyFill: {
    width: '100%',
  },
});
