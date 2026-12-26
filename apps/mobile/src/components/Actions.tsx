import React from 'react';
import {
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import {
  Button,
  Chip,
  IconButton,
  SegmentedButtons,
  Text,
  TouchableRipple,
} from 'react-native-paper';
import { Symbol } from '../icons/Symbols';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export type OrchButtonVariant = 'filled' | 'tonal' | 'outlined' | 'text' | 'danger';
export type OrchButtonSize = 'extra-small' | 'small' | 'medium' | 'large';

export interface OrchButtonProps {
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
}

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
}: OrchButtonProps) {
  const { colors } = useOrchTheme();
  const mode =
    variant === 'danger'
      ? 'filled'
      : variant === 'tonal'
        ? 'tonal'
        : variant === 'outlined'
          ? 'outlined'
          : variant === 'text'
            ? 'text'
            : 'filled';

  const buttonColor =
    variant === 'danger'
      ? colors.error
      : variant === 'filled'
        ? colors.primary
        : variant === 'tonal'
          ? colors.surfaceContainerHigh
          : undefined;
  const textColor =
    variant === 'danger'
      ? colors.onError
      : variant === 'filled'
        ? colors.onPrimary
        : variant === 'tonal'
          ? colors.onSurface
          : variant === 'outlined'
            ? colors.onSurface
            : colors.primary;

  return (
    <Button
      mode={mode}
      size={size}
      shape="round"
      loading={loading}
      disabled={disabled || loading}
      buttonColor={buttonColor}
      textColor={textColor}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel ?? label}
      icon={
        glyph
          ? ({ color: iconColor, size: iconSize }) => (
              <Symbol
                glyph={glyph}
                size={iconSize}
                color={typeof iconColor === 'string' ? iconColor : textColor}
                filled={glyphFilled}
              />
            )
          : undefined
      }
      style={[fullWidth && styles.fullWidth, style]}
      contentStyle={size === 'medium' ? styles.mediumButtonContent : undefined}
    >
      {label}
    </Button>
  );
}

export interface OrchIconButtonProps {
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
}: OrchIconButtonProps) {
  const { colors } = useOrchTheme();
  const resolvedContainer =
    containerColor ??
    (variant === 'filled'
      ? colors.primary
      : variant === 'tonal'
        ? colors.surfaceContainerHigh
        : undefined);
  const resolvedIconColor =
    color ??
    (variant === 'filled'
      ? colors.onPrimary
      : colors.onSurface);

  return (
    <IconButton
      mode={variant}
      size={size}
      selected={selected}
      disabled={disabled}
      loading={loading}
      containerColor={resolvedContainer}
      iconColor={resolvedIconColor}
      aria-label={accessibilityLabel}
      onPress={onPress}
      style={[styles.iconButtonReset, style]}
      icon={({ color: iconColor }) => (
        <Symbol
          glyph={glyph}
          size={iconSize}
          color={typeof iconColor === 'string' ? iconColor : resolvedIconColor}
          filled={filled || Boolean(selected)}
        />
      )}
    />
  );
}

export interface OrchIconGroupItemProps {
  glyph: string;
  accessibilityLabel: string;
  onPress?: () => void;
  active?: boolean;
  disabled?: boolean;
  color?: string;
}

export function OrchIconGroupItem({
  glyph,
  accessibilityLabel,
  onPress,
  active = false,
  disabled = false,
  color,
}: OrchIconGroupItemProps) {
  const { colors } = useOrchTheme();
  const iconColor = color ?? (active ? colors.primary : colors.onSurfaceVariant);

  return (
    <TouchableRipple
      onPress={onPress}
      disabled={disabled}
      borderless
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[
        styles.iconGroupItem,
        active && { backgroundColor: colors.surfaceContainerHighest },
        disabled && styles.disabledOpacity,
      ]}
    >
      <Symbol glyph={glyph} size={20} color={iconColor} filled={active} />
    </TouchableRipple>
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

export interface OrchActionChipProps {
  label: string;
  onPress?: () => void;
  glyph?: string;
  glyphColor?: string;
  selected?: boolean;
  compact?: boolean;
  onClose?: () => void;
  style?: StyleProp<ViewStyle>;
}

export function OrchActionChip({
  label,
  onPress,
  glyph,
  glyphColor,
  selected = false,
  compact = false,
  onClose,
  style,
}: OrchActionChipProps) {
  const { colors } = useOrchTheme();
  return (
    <Chip
      mode={selected ? 'flat' : 'outlined'}
      selected={selected}
      onPress={onPress}
      onClose={onClose}
      showSelectedCheck={false}
      backgroundColor={selected ? colors.surfaceContainerHighest : colors.surfaceContainer}
      selectedColor={selected ? colors.primary : colors.onSurface}
      borderRadius={OrchShapes.extraExtraLarge}
      style={[
        compact && styles.compactChip,
        {
          borderColor: selected ? 'transparent' : colors.outline,
        },
        style,
      ]}
      textStyle={[
        OrchTextStyles.labelMedium,
        { color: selected ? colors.onSurface : colors.onSurface },
      ]}
      icon={
        glyph
          ? () => (
              <Symbol
                glyph={glyph}
                size={16}
                color={glyphColor ?? (selected ? colors.primary : colors.onSurfaceVariant)}
              />
            )
          : undefined
      }
    >
      {label}
    </Chip>
  );
}

export interface OrchFilterChipProps {
  label: string;
  selected: boolean;
  onPress: () => void;
  glyph?: string;
  style?: StyleProp<ViewStyle>;
}

export function OrchFilterChip({
  label,
  selected,
  onPress,
  glyph,
  style,
}: OrchFilterChipProps) {
  const { colors } = useOrchTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      style={({ pressed }) => [
        styles.filterChip,
        {
          backgroundColor: selected ? colors.surfaceContainerHighest : 'transparent',
          borderColor: selected ? 'transparent' : colors.outline,
          opacity: pressed ? 0.85 : 1,
        },
        style,
      ]}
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
        style={[
          OrchTextStyles.labelMedium,
          { color: selected ? colors.onSurface : colors.onSurfaceVariant },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  glyph?: string;
}

export function OrchSegmentedControl<T extends string>({
  value,
  options,
  onChange,
  style,
}: {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (next: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <SegmentedButtons
      value={value}
      onValueChange={(next) => onChange(next as T)}
      density="small"
      style={style}
      buttons={options.map((opt) => ({
        value: opt.value,
        label: opt.label,
        icon: opt.glyph
          ? ({ color }) => (
              <Symbol
                glyph={opt.glyph!}
                size={16}
                color={typeof color === 'string' ? color : undefined}
              />
            )
          : undefined,
      }))}
    />
  );
}

const styles = StyleSheet.create({
  fullWidth: {
    width: '100%',
  },
  mediumButtonContent: {
    height: 48,
  },
  iconButtonReset: {
    margin: 0,
  },
  iconGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: OrchShapes.extraExtraLarge,
    padding: 3,
    gap: 2,
  },
  iconGroupItem: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabledOpacity: {
    opacity: 0.45,
  },
  compactChip: {
    paddingVertical: 0,
  },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: 14,
    borderRadius: OrchShapes.extraExtraLarge,
    borderWidth: 1,
  },
});
