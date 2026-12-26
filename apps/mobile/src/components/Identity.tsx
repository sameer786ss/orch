import React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { Text } from 'react-native-paper';
import { Symbol } from '../icons/Symbols';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export function OrchTile({
  glyph,
  color,
  size = 40,
  radius = OrchShapes.medium,
  style,
}: {
  glyph: string;
  color: string;
  size?: number;
  radius?: number;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View
      style={[
        styles.tile,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: `${color}1F`,
        },
        style,
      ]}
    >
      <Symbol glyph={glyph} size={Math.round(size * 0.5)} color={color} />
    </View>
  );
}

export function OrchAvatar({
  photoUrl,
  name,
  email,
  size = 38,
  style,
}: {
  photoUrl?: string | null;
  name?: string | null;
  email?: string | null;
  size?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, extra } = useOrchTheme();
  const initialSource = (name?.trim() || email?.trim() || '?')[0]?.toUpperCase() ?? '?';

  if (photoUrl?.trim()) {
    return (
      <View
        style={[
          styles.avatarFallback,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: extra.avatar,
            overflow: 'hidden',
          },
          style,
        ]}
      >
        <Image
          source={{ uri: photoUrl }}
          contentFit="cover"
          style={StyleSheet.absoluteFill}
        />
      </View>
    );
  }

  return (
    <View
      style={[
        styles.avatarFallback,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: extra.avatar,
        },
        style,
      ]}
    >
      <Text
        style={[
          OrchTextStyles.labelLarge,
          {
            color: colors.onSurface,
            fontSize: Math.max(12, Math.round(size * 0.42)),
          },
        ]}
      >
        {initialSource}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  tile: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
