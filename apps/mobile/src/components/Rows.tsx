import React, { useRef } from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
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

export function OrchSwipeToDelete({
  enabled = true,
  borderRadius = OrchShapes.medium,
  onDelete,
  children,
}: {
  enabled?: boolean;
  borderRadius?: number;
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
      containerStyle={[styles.swipeContainer, { borderRadius }]}
      onSwipeableOpen={(direction) => {
        swipeableRef.current?.close();
        if (direction === 'right') {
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
  swipeContainer: {
    overflow: 'hidden',
  },
  deleteAction: {
    width: 80,
    justifyContent: 'center',
    alignItems: 'center',
  },
});
