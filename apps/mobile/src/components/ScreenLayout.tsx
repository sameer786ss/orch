import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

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

const styles = StyleSheet.create({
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
});
