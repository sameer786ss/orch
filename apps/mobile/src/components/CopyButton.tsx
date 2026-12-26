import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, type StyleProp, type ViewStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Symbol, Symbols } from '../icons/Symbols';
import { useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export function OrchCopyButton({
  text,
  label,
  size = 17,
  color,
  accessibilityLabel = 'Copy',
  style,
}: {
  text: string;
  label?: string;
  size?: number;
  color?: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handlePress = async () => {
    await Clipboard.setStringAsync(text);
    void Haptics.selectionAsync();
    setCopied(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopied(false), 1600);
  };

  const fg = copied ? colors.primary : (color ?? colors.onSurfaceVariant);

  return (
    <Pressable
      onPress={() => void handlePress()}
      hitSlop={8}
      android_ripple={{ color: `${fg}24`, borderless: true }}
      accessibilityRole="button"
      accessibilityLabel={copied ? 'Copied' : accessibilityLabel}
      style={({ pressed }) => [
        styles.button,
        pressed && styles.pressed,
        style,
      ]}
    >
      <Symbol
        glyph={copied ? Symbols.Check : Symbols.ContentCopy}
        size={size}
        color={fg}
      />
      {label ? (
        <Text style={[OrchTextStyles.labelSmall, { color: fg }]}>
          {copied ? 'Copied' : label}
        </Text>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 6,
    borderRadius: 8,
  },
  pressed: {
    opacity: 0.72,
  },
});
