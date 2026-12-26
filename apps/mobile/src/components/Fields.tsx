import React, { useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextInputSubmitEditingEvent,
  type ViewStyle,
} from 'react-native';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export function OrchField({
  value,
  onChangeText,
  placeholder,
  label,
  autoFocus = false,
  keyboardType,
  autoCapitalize = 'none',
  autoCorrect = false,
  returnKeyType,
  onSubmitEditing,
  multiline = false,
  maxLength,
  disabled = false,
  error = false,
  style,
  inputRef,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  label?: string;
  autoFocus?: boolean;
  keyboardType?: TextInputProps['keyboardType'];
  autoCapitalize?: TextInputProps['autoCapitalize'];
  autoCorrect?: boolean;
  returnKeyType?: TextInputProps['returnKeyType'];
  onSubmitEditing?: (e: TextInputSubmitEditingEvent) => void;
  multiline?: boolean;
  maxLength?: number;
  disabled?: boolean;
  error?: boolean;
  style?: StyleProp<ViewStyle>;
  inputRef?: React.Ref<React.ComponentRef<typeof TextInput>>;
}) {
  const { colors } = useOrchTheme();
  const [focused, setFocused] = useState(false);
  const borderColor = error
    ? colors.error
    : focused
      ? colors.primary
      : colors.outline;

  return (
    <View style={[styles.fieldWrap, style]}>
      {label ? (
        <Text
          style={[
            OrchTextStyles.labelMedium,
            { color: error ? colors.error : colors.onSurfaceVariant },
          ]}
        >
          {label}
        </Text>
      ) : null}
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.onSurfaceVariant}
        autoFocus={autoFocus}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        returnKeyType={returnKeyType}
        onSubmitEditing={onSubmitEditing}
        multiline={multiline}
        maxLength={maxLength}
        editable={!disabled}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          OrchTextStyles.bodyMedium,
          styles.fieldInput,
          {
            color: colors.onSurface,
            backgroundColor: colors.surfaceContainerHigh,
            borderColor,
            opacity: disabled ? 0.55 : 1,
          },
        ]}
      />
    </View>
  );
}

export function OrchSearchField({
  value,
  onChangeText,
  placeholder = 'Search',
  autoFocus = false,
  onSubmitEditing,
  style,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  onSubmitEditing?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useOrchTheme();
  return (
    <View
      style={[
        styles.searchWrap,
        { backgroundColor: colors.surfaceContainerHigh },
        style,
      ]}
    >
      <Symbol glyph={Symbols.Search} size={20} color={colors.onSurfaceVariant} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.onSurfaceVariant}
        autoFocus={autoFocus}
        returnKeyType="search"
        onSubmitEditing={onSubmitEditing}
        autoCapitalize="none"
        autoCorrect={false}
        style={[
          OrchTextStyles.bodyMedium,
          styles.searchInput,
          { color: colors.onSurface },
        ]}
      />
      {value.length > 0 ? (
        <Pressable
          onPress={() => onChangeText('')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
        >
          <Symbol glyph={Symbols.Close} size={18} color={colors.onSurfaceVariant} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fieldWrap: {
    gap: 6,
  },
  fieldInput: {
    minHeight: 46,
    borderRadius: OrchShapes.medium,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 46,
    borderRadius: OrchShapes.extraExtraLarge,
    paddingHorizontal: 14,
  },
  searchInput: {
    flex: 1,
    height: '100%',
    paddingVertical: 0,
  },
});
