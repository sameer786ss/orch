import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { OrchTextStyles } from '../theme/typography';
import { useOrchTheme } from '../theme/theme';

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
  avatarFallback: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
