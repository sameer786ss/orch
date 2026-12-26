import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Symbol } from '../icons/Symbols';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export type OrchButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger';
type OrchButtonSize = 'extra-small' | 'small' | 'medium' | 'large';

export function OrchButton({
  label,
  onPress,
  variant = 'filled',
  size = 'small',
  glyph,
  glyphFilled = false,
  loading = false,
  disabled = false,
  fullWidth = false,
  style,
  accessibilityLabel,
}: {
  label: string;
  onPress?: (e: GestureResponderEvent) => void;
  variant?: OrchButtonVariant;
  size?: OrchButtonSize;
  glyph?: string;
  glyphFilled?: boolean;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}) {
  const { colors } = useOrchTheme();
  const isDisabled = disabled || loading;

  const bg =
    variant === 'danger'
      ? colors.error
      : variant === 'filled'
        ? colors.primary
        : variant === 'tonal'
          ? colors.surfaceContainerHigh
          : 'transparent';

  const fg =
    variant === 'danger'
      ? colors.onError
      : variant === 'filled'
        ? colors.onPrimary
        : variant === 'tonal' || variant === 'outlined'
          ? colors.onSurface
          : colors.primary;

  const borderColor = variant === 'outlined' ? colors.outline : 'transparent';

  const height =
    size === 'extra-small'
      ? 34
      : size === 'small'
        ? 40
        : size === 'medium'
          ? 48
          : 54;
  const px = size === 'extra-small' ? 12 : size === 'small' ? 16 : 20;
  const iconSize = size === 'extra-small' ? 16 : 18;
  const textStyle =
    size === 'extra-small' ? OrchTextStyles.labelMedium : OrchTextStyles.labelLarge;

  return (
    <View
      style={[
        styles.buttonOuter,
        {
          minHeight: height,
          backgroundColor: bg,
          borderColor,
          borderWidth: variant === 'outlined' ? 1 : 0,
        },
        fullWidth && styles.fullWidth,
        isDisabled && styles.disabled,
        style,
      ]}
    >
      <Pressable
        onPress={onPress}
        disabled={isDisabled}
        android_ripple={{ color: `${fg}24`, foreground: true }}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ disabled: isDisabled, busy: loading }}
        style={({ pressed }) => [
          styles.buttonInner,
          { minHeight: height, paddingHorizontal: px },
          pressed && styles.pressed,
        ]}
      >
        {loading ? (
          <ActivityIndicator size={iconSize} color={fg} />
        ) : glyph ? (
          <Symbol glyph={glyph} size={iconSize} color={fg} filled={glyphFilled} />
        ) : null}
        <Text numberOfLines={1} style={[textStyle, { color: fg }]}>
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

export function OrchIconButton({
  glyph,
  onPress,
  accessibilityLabel,
  variant = 'standard',
  size = 'small',
  selected,
  filled = false,
  disabled = false,
  loading = false,
  color,
  containerColor,
  iconSize = 20,
  style,
}: {
  glyph: string;
  onPress?: () => void;
  accessibilityLabel: string;
  variant?: 'standard' | 'filled' | 'tonal' | 'outlined';
  size?: 'extra-small' | 'small' | 'medium';
  selected?: boolean;
  filled?: boolean;
  disabled?: boolean;
  loading?: boolean;
  color?: string;
  containerColor?: string;
  iconSize?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const isDisabled = disabled || loading;

  const boxSize = size === 'extra-small' ? 36 : size === 'small' ? 42 : 48;
  const resolvedContainer =
    containerColor ??
    (variant === 'filled'
      ? colors.primary
      : variant === 'tonal'
        ? colors.surfaceContainerHigh
        : 'transparent');
  const resolvedIconColor =
    color ?? (variant === 'filled' ? colors.onPrimary : colors.onSurface);

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      hitSlop={6}
      android_ripple={{ color: `${resolvedIconColor}28`, borderless: true }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: isDisabled, busy: loading, selected }}
      style={({ pressed }) => [
        styles.iconButton,
        {
          width: boxSize,
          height: boxSize,
          borderRadius: boxSize / 2,
          backgroundColor: resolvedContainer,
          borderColor: variant === 'outlined' ? colors.outline : 'transparent',
          borderWidth: variant === 'outlined' ? 1 : 0,
        },
        isDisabled && styles.disabled,
        pressed && styles.pressed,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size={iconSize - 2} color={resolvedIconColor} />
      ) : (
        <Symbol
          glyph={glyph}
          size={iconSize}
          color={resolvedIconColor}
          filled={filled || Boolean(selected)}
        />
      )}
    </Pressable>
  );
}

export function OrchIconGroupItem({
  glyph,
  accessibilityLabel,
  onPress,
  active = false,
  disabled = false,
  color,
}: {
  glyph: string;
  accessibilityLabel: string;
  onPress?: () => void;
  active?: boolean;
  disabled?: boolean;
  color?: string;
}) {
  const { colors } = useOrchTheme();
  const iconColor = color ?? (active ? colors.primary : colors.onSurfaceVariant);

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      android_ripple={{ color: `${colors.onSurface}24`, borderless: true }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={({ pressed }) => [
        styles.iconGroupItem,
        active && { backgroundColor: colors.surfaceContainerHighest },
        disabled && styles.disabled,
        pressed && styles.pressed,
      ]}
    >
      <Symbol glyph={glyph} size={20} color={iconColor} filled={active} />
    </Pressable>
  );
}

export function OrchIconGroup({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View
      style={[
        styles.iconGroup,
        { backgroundColor: colors.surfaceContainerHigh },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function OrchActionChip({
  label,
  onPress,
  glyph,
  glyphColor,
  selected = false,
  disabled = false,
  loading = false,
  compact = false,
  onClose,
  style,
}: {
  label: string;
  onPress?: () => void;
  glyph?: string;
  glyphColor?: string;
  selected?: boolean;
  disabled?: boolean;
  loading?: boolean;
  compact?: boolean;
  onClose?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  const isDisabled = disabled || loading;
  const fg = selected ? colors.primary : colors.onSurfaceVariant;

  return (
    <View
      style={[
        styles.chipOuter,
        {
          backgroundColor: selected
            ? colors.surfaceContainerHighest
            : colors.surfaceContainer,
          borderColor: selected ? 'transparent' : colors.outline,
        },
        isDisabled && styles.disabled,
        style,
      ]}
    >
      <Pressable
        onPress={onPress}
        disabled={isDisabled}
        android_ripple={{ color: `${colors.onSurface}1F`, foreground: true }}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected, disabled: isDisabled, busy: loading }}
        style={({ pressed }) => [
          styles.chipInner,
          compact && styles.compactChip,
          pressed && styles.pressed,
        ]}
      >
        {loading ? (
          <ActivityIndicator size={14} color={fg} />
        ) : glyph ? (
          <Symbol glyph={glyph} size={16} color={glyphColor ?? fg} />
        ) : null}
        <Text numberOfLines={1} style={[OrchTextStyles.labelMedium, { color: colors.onSurface }]}>
          {label}
        </Text>
        {onClose ? (
          <Pressable onPress={onClose} hitSlop={6} accessibilityLabel={`Remove ${label}`}>
            <Symbol glyph={'\uE5CD'} size={15} color={colors.onSurfaceVariant} />
          </Pressable>
        ) : null}
      </Pressable>
    </View>
  );
}

export function OrchFilterChip({
  label,
  selected,
  onPress,
  glyph,
  style,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  glyph?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View
      style={[
        styles.chipOuter,
        {
          backgroundColor: selected
            ? colors.surfaceContainerHighest
            : 'transparent',
          borderColor: selected ? 'transparent' : colors.outline,
        },
        style,
      ]}
    >
      <Pressable
        onPress={onPress}
        android_ripple={{ color: `${colors.onSurface}1F`, foreground: true }}
        accessibilityRole="tab"
        accessibilityState={{ selected }}
        style={({ pressed }) => [styles.chipInner, pressed && styles.pressed]}
      >
        {glyph ? (
          <Symbol
            glyph={glyph}
            size={16}
            color={selected ? colors.primary : colors.onSurfaceVariant}
            filled={selected}
          />
        ) : null}
        <Text
          numberOfLines={1}
          style={[
            OrchTextStyles.labelMedium,
            { color: selected ? colors.onSurface : colors.onSurfaceVariant },
          ]}
        >
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

export function OrchSegmentedControl<T extends string>({
  value,
  options,
  onChange,
  style,
}: {
  value: T;
  options: readonly { value: T; label: string; glyph?: string }[];
  onChange: (next: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View
      style={[
        styles.segmentedWrap,
        {
          backgroundColor: colors.surfaceContainerHigh,
          borderColor: colors.outlineVariant,
        },
        style,
      ]}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const fg = active ? colors.onPrimaryContainer : colors.onSurfaceVariant;
        return (
          <Pressable
            key={opt.value}
            onPress={() => onChange(opt.value)}
            android_ripple={{ color: `${colors.primary}22`, foreground: true }}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[
              styles.segmentedBtn,
              active && { backgroundColor: colors.primaryContainer },
            ]}
          >
            {opt.glyph ? <Symbol glyph={opt.glyph} size={16} color={fg} /> : null}
            <Text
              numberOfLines={1}
              style={[
                OrchTextStyles.labelMedium,
                { color: active ? colors.onSurface : colors.onSurfaceVariant },
              ]}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  buttonOuter: {
    borderRadius: OrchShapes.extraExtraLarge,
    overflow: 'hidden',
    alignSelf: 'flex-start',
  },
  fullWidth: {
    width: '100%',
    alignSelf: 'stretch',
  },
  buttonInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  iconButton: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: OrchShapes.extraExtraLarge,
    padding: 3,
    gap: 2,
  },
  iconGroupItem: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOuter: {
    borderRadius: OrchShapes.extraExtraLarge,
    borderWidth: 1,
    overflow: 'hidden',
  },
  chipInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  compactChip: {
    minHeight: 30,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  segmentedWrap: {
    flexDirection: 'row',
    borderRadius: OrchShapes.extraExtraLarge,
    borderWidth: 1,
    padding: 3,
    gap: 3,
  },
  segmentedBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 38,
    paddingHorizontal: 10,
    borderRadius: OrchShapes.extraExtraLarge,
    overflow: 'hidden',
  },
  disabled: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.85,
  },
});
