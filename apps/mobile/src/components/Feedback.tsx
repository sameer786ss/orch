import React, { useEffect } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { OrchButton } from './Actions';

export function OrchNotice({
  message,
  tone = 'error',
  glyph,
  actionLabel,
  onAction,
  style,
}: {
  message: string;
  tone?: 'error' | 'info' | 'warning';
  glyph?: string;
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const bg =
    tone === 'error'
      ? colors.errorContainer
      : tone === 'warning'
        ? colors.primaryContainer
        : colors.surfaceContainerHigh;
  const fg =
    tone === 'error'
      ? colors.onErrorContainer
      : tone === 'warning'
        ? colors.onPrimaryContainer
        : colors.onSurface;
  const iconGlyph =
    glyph ??
    (tone === 'error'
      ? Symbols.Error
      : tone === 'warning'
        ? Symbols.Warning
        : Symbols.Info);

  return (
    <View style={[styles.notice, { backgroundColor: bg }, style]}>
      <Symbol glyph={iconGlyph} size={18} color={fg} />
      <Text style={[OrchTextStyles.bodySmall, styles.noticeText, { color: fg }]}>
        {message}
      </Text>
      {actionLabel && onAction ? (
        <OrchButton label={actionLabel} variant="text" size="extra-small" onPress={onAction} />
      ) : null}
    </View>
  );
}

export function OrchEmptyState({
  title,
  subtitle,
  glyph,
  actionLabel,
  onAction,
  style,
}: {
  title: string;
  subtitle?: string;
  glyph?: string;
  actionLabel?: string;
  onAction?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View style={[styles.emptyState, style]}>
      {glyph ? (
        <View
          style={[
            styles.emptyBadge,
            { backgroundColor: colors.surfaceContainerHigh },
          ]}
        >
          <Symbol glyph={glyph} size={24} color={colors.onSurfaceVariant} />
        </View>
      ) : null}
      <Text
        style={[
          OrchTextStyles.titleMedium,
          styles.emptyTitle,
          { color: colors.onSurface },
        ]}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text
          style={[
            OrchTextStyles.bodyMedium,
            styles.emptySubtitle,
            { color: colors.onSurfaceVariant },
          ]}
        >
          {subtitle}
        </Text>
      ) : null}
      {actionLabel && onAction ? (
        <OrchButton
          label={actionLabel}
          variant="tonal"
          onPress={onAction}
          style={styles.emptyAction}
        />
      ) : null}
    </View>
  );
}

export function OrchSnackbar({
  message,
  visible,
  onDismiss,
  actionLabel,
  onAction,
  duration = 3200,
}: {
  message: string | null;
  visible: boolean;
  onDismiss: () => void;
  actionLabel?: string;
  onAction?: () => void;
  duration?: number;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!visible || !message) return;
    const t = setTimeout(onDismiss, duration);
    return () => clearTimeout(t);
  }, [visible, message, duration, onDismiss]);

  if (!visible || !message) return null;

  return (
    <Animated.View
      entering={FadeInDown.duration(180)}
      exiting={FadeOutDown.duration(150)}
      pointerEvents="box-none"
      style={[
        styles.snackbarWrap,
        { bottom: Math.max(16, insets.bottom + 12) },
      ]}
    >
      <View
        style={[
          styles.snackbar,
          { backgroundColor: colors.inverseSurface },
        ]}
      >
        <Text
          style={[
            OrchTextStyles.bodyMedium,
            styles.snackbarText,
            { color: colors.inverseOnSurface },
          ]}
        >
          {message}
        </Text>
        {actionLabel && onAction ? (
          <OrchButton
            label={actionLabel}
            variant="text"
            size="extra-small"
            onPress={onAction}
          />
        ) : null}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: OrchShapes.medium,
  },
  noticeText: {
    flex: 1,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingVertical: 36,
    gap: 10,
  },
  emptyBadge: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    textAlign: 'center',
  },
  emptySubtitle: {
    textAlign: 'center',
  },
  emptyAction: {
    marginTop: 6,
  },
  snackbarWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
    zIndex: 100,
  },
  snackbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    width: '100%',
    maxWidth: 520,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: OrchShapes.medium,
    elevation: 4,
  },
  snackbarText: {
    flex: 1,
  },
});
