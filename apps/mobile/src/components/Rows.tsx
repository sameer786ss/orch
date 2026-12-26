import React, { useRef } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import { Text } from 'react-native-paper';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export function OrchSectionLabel({
  text,
  style,
}: {
  text: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View style={[styles.sectionWrap, style]}>
      <Text style={[OrchTextStyles.labelLarge, { color: colors.onSurfaceVariant }]}>
        {text}
      </Text>
    </View>
  );
}

export function OrchMeta({
  text,
  glyph,
  color,
  style,
}: {
  text: string;
  glyph?: string;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const fg = color ?? colors.onSurfaceVariant;
  return (
    <View style={[styles.metaRow, style]}>
      {glyph ? <Symbol glyph={glyph} size={14} color={fg} /> : null}
      <Text
        numberOfLines={1}
        style={[OrchTextStyles.labelSmall, { color: fg }]}
      >
        {text}
      </Text>
    </View>
  );
}

export function OrchSwipeToDelete({
  enabled = true,
  onDelete,
  children,
}: {
  enabled?: boolean;
  onDelete: () => void;
  children: React.ReactNode;
}) {
  const { colors } = useOrchTheme();
  const swipeableRef = useRef<React.ComponentRef<typeof ReanimatedSwipeable>>(null);

  if (!enabled) {
    return <>{children}</>;
  }

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      overshootRight={false}
      friction={2}
      rightThreshold={72}
      containerStyle={styles.swipeContainer}
      onSwipeableOpen={(direction) => {
        swipeableRef.current?.close();
        if (direction === 'left' || direction === 'right') {
          onDelete();
        }
      }}
      renderRightActions={() => (
        <View
          style={[
            styles.deleteAction,
            { backgroundColor: colors.errorContainer },
          ]}
        >
          <Symbol glyph={Symbols.Delete} size={22} color={colors.onErrorContainer} />
        </View>
      )}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

const styles = StyleSheet.create({
  sectionWrap: {
    paddingTop: 12,
    paddingBottom: 6,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  swipeContainer: {
    borderRadius: OrchShapes.medium,
    overflow: 'hidden',
  },
  deleteAction: {
    width: 80,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
