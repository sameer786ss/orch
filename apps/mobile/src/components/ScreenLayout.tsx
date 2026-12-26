import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Symbols } from '../icons/Symbols';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { OrchIconButton } from './Actions';

export function OrchTopBar({
  title,
  subtitle,
  onBack,
  backGlyph = Symbols.ArrowBack,
  backAccessibilityLabel = 'Back',
  navigationIcon,
  actions,
  backgroundColor,
  foregroundColor,
  subtitleColor,
  style,
}: {
  title?: string;
  subtitle?: string;
  onBack?: () => void;
  backGlyph?: string;
  backAccessibilityLabel?: string;
  navigationIcon?: React.ReactNode;
  actions?: React.ReactNode;
  backgroundColor?: string;
  foregroundColor?: string;
  subtitleColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const bg = backgroundColor ?? colors.surface;
  const fg = foregroundColor ?? colors.onSurface;
  const subFg = subtitleColor ?? colors.onSurfaceVariant;

  return (
    <View
      style={[
        styles.topBar,
        {
          backgroundColor: bg,
          paddingTop: insets.top,
          paddingLeft: Math.max(8, insets.left + 8),
          paddingRight: Math.max(8, insets.right + 8),
        },
        style,
      ]}
    >
      <View style={styles.topBarInner}>
        {navigationIcon ??
          (onBack ? (
            <OrchIconButton
              glyph={backGlyph}
              color={fg}
              accessibilityLabel={backAccessibilityLabel}
              onPress={onBack}
            />
          ) : null)}
        <View style={styles.titleBlock}>
          {title ? (
            <Text
              numberOfLines={1}
              style={[OrchTextStyles.titleMedium, { color: fg }]}
            >
              {title}
            </Text>
          ) : null}
          {subtitle ? (
            <Text
              numberOfLines={1}
              style={[OrchTextStyles.bodySmall, { color: subFg }]}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
        {actions ? <View style={styles.actionsRow}>{actions}</View> : null}
      </View>
    </View>
  );
}

export function OrchScaffold({
  topBar,
  bottomBar,
  children,
  centered = false,
  applyBottomInset = false,
  backgroundColor,
  style,
}: {
  topBar?: React.ReactNode;
  bottomBar?: React.ReactNode;
  children: React.ReactNode;
  centered?: boolean;
  applyBottomInset?: boolean;
  backgroundColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const bg = backgroundColor ?? colors.background;

  return (
    <View style={[styles.scaffold, { backgroundColor: bg }, style]}>
      {topBar}
      <View
        style={[
          styles.body,
          {
            paddingTop: topBar ? 0 : insets.top,
            paddingLeft: insets.left,
            paddingRight: insets.right,
            paddingBottom: applyBottomInset ? insets.bottom : 0,
          },
        ]}
      >
        {centered ? (
          <View style={[styles.centeredColumn, { maxWidth: OrchDimens.ContentMaxWidth }]}>
            {children}
          </View>
        ) : (
          children
        )}
      </View>
      {bottomBar}
    </View>
  );
}

export function OrchSheetHeader({
  title,
  subtitle,
  trailing,
  style,
}: {
  title: string;
  subtitle?: string;
  trailing?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View style={[styles.sheetHeaderRow, style]}>
      <View style={styles.sheetHeaderText}>
        <Text
          numberOfLines={1}
          style={[OrchTextStyles.headlineSmall, { color: colors.onSurface }]}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            numberOfLines={2}
            style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

export function OrchExpandable({
  expanded,
  children,
  style,
}: {
  expanded: boolean;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  if (!expanded) return null;
  return (
    <Animated.View
      entering={FadeIn.duration(160)}
      exiting={FadeOut.duration(120)}
      layout={LinearTransition.duration(180)}
      style={[styles.expandable, style]}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    width: '100%',
  },
  topBarInner: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
  },
  titleBlock: {
    flex: 1,
    paddingHorizontal: 6,
    justifyContent: 'center',
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  scaffold: {
    flex: 1,
  },
  body: {
    flex: 1,
  },
  centeredColumn: {
    flex: 1,
    width: '100%',
    alignSelf: 'center',
  },
  sheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 14,
    paddingBottom: 12,
  },
  sheetHeaderText: {
    flex: 1,
    gap: 2,
  },
  expandable: {
    overflow: 'hidden',
  },
});
