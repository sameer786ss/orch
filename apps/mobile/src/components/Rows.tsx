import React, { useEffect, useRef } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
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
  const swipeableRef =
    useRef<React.ComponentRef<typeof ReanimatedSwipeable>>(null);

  useEffect(() => {
    if (!enabled) {
      swipeableRef.current?.close();
    }
  }, [enabled]);

  if (!enabled) {
    return <>{children}</>;
  }

  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      overshootRight={false}
      friction={1.5}
      rightThreshold={38}
      dragOffsetFromLeft={9999}
      dragOffsetFromRight={-18}
      containerStyle={[styles.swipeContainer, { borderRadius }]}
      renderRightActions={(_progress, _drag, swipeable) => (
        <Pressable
          onPress={() => {
            swipeable.close();
            onDelete();
          }}
          android_ripple={{
            color: `${colors.onErrorContainer}24`,
            foreground: true,
          }}
          accessibilityRole="button"
          accessibilityLabel="Delete"
          style={({ pressed }) => [
            styles.deleteAction,
            { backgroundColor: colors.errorContainer },
            pressed && styles.deletePressed,
          ]}
        >
          <Symbol
            glyph={Symbols.Delete}
            size={20}
            color={colors.onErrorContainer}
          />
          <Text
            style={[
              OrchTextStyles.labelSmall,
              { color: colors.onErrorContainer },
            ]}
          >
            Delete
          </Text>
        </Pressable>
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
    width: 84,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 2,
  },
  deletePressed: {
    opacity: 0.85,
  },
});
