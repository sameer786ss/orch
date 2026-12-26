import React, { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useOrchTheme } from '../theme/theme';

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
  style,
}: {
  color: string;
  size?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
        },
        style,
      ]}
    />
  );
}

export function OrchRunStatusIndicator({
  running,
  color,
  size = 18,
}: {
  running: boolean;
  color: string;
  halo?: boolean;
  size?: number;
}) {
  return (
    <View style={[styles.indicatorBox, { width: size, height: size }]}>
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

export function OrchProgressBar({
  progress,
  height = 6,
  color,
  trackColor,
  style,
}: {
  progress: number;
  height?: number;
  color?: string;
  trackColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const fillColor = color ?? colors.primary;
  const bgColor = trackColor ?? colors.surfaceContainerHighest;

  return (
    <View
      style={[
        styles.progressTrack,
        {
          height,
          borderRadius: height / 2,
          backgroundColor: bgColor,
        },
        style,
      ]}
    >
      <View
        style={{
          height: '100%',
          width: `${Math.round(clamped * 1000) / 10}%`,
          backgroundColor: fillColor,
          borderRadius: height / 2,
        }}
      />
    </View>
  );
}

export function useIntervalTick(active: boolean, intervalMs = 30_000): number {
  const [now, setNow] = React.useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  indicatorBox: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  progressTrack: {
    width: '100%',
    overflow: 'hidden',
  },
});
