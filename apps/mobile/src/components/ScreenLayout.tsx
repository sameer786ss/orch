import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Appbar, Text } from 'react-native-paper';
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
  style,
}: {
  title?: string;
  subtitle?: string;
  onBack?: () => void;
  backGlyph?: string;
  backAccessibilityLabel?: string;
  navigationIcon?: React.ReactNode;
  actions?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <Appbar.Header
      mode="small"
      elevated={false}
      style={[
        styles.topBar,
        { backgroundColor: colors.surface },
        style,
      ]}
    >
      {navigationIcon ??
        (onBack ? (
          <OrchIconButton
            glyph={backGlyph}
            accessibilityLabel={backAccessibilityLabel}
            onPress={onBack}
          />
        ) : null)}
      <View style={styles.titleBlock}>
        {title ? (
          <Text
            numberOfLines={1}
            style={[OrchTextStyles.titleMedium, { color: colors.onSurface }]}
          >
            {title}
          </Text>
        ) : null}
        {subtitle ? (
          <Text
            numberOfLines={1}
            style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {actions ? <View style={styles.actionsRow}>{actions}</View> : null}
    </Appbar.Header>
  );
}

export function OrchScaffold({
  topBar,
  bottomBar,
  children,
  centered = false,
  backgroundColor,
  style,
}: {
  topBar?: React.ReactNode;
  bottomBar?: React.ReactNode;
  children: React.ReactNode;
  centered?: boolean;
  backgroundColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const bg = backgroundColor ?? colors.background;

  return (
    <View style={[styles.scaffold, { backgroundColor: bg }, style]}>
      {topBar}
      <View style={[styles.body, !topBar && { paddingTop: insets.top }]}>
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
    paddingHorizontal: 8,
    elevation: 0,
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
  expandable: {
    overflow: 'hidden',
  },
});
