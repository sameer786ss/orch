import React from 'react';
import {
  StyleSheet,
  type StyleProp,
  type TextInputProps,
  type TextInputSubmitEditingEvent,
  type ViewStyle,
} from 'react-native';
import { Searchbar, TextInput } from 'react-native-paper';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export interface OrchFieldProps {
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
}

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
}: OrchFieldProps) {
  const { colors } = useOrchTheme();
  return (
    <TextInput
      ref={inputRef}
      variant="outlined"
      label={label}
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
      disabled={disabled}
      error={error}
      theme={{
        colors: {
          primary: colors.primary,
          outline: colors.outline,
          onSurface: colors.onSurface,
        },
        shapes: {
          corner: { extraSmall: OrchShapes.medium },
        },
      }}
      style={[
        OrchTextStyles.bodyMedium,
        { backgroundColor: colors.surfaceContainer },
        style,
      ]}
    />
  );
}

export interface OrchSearchFieldProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  onSubmitEditing?: () => void;
  style?: StyleProp<ViewStyle>;
}

export function OrchSearchField({
  value,
  onChangeText,
  placeholder = 'Search',
  autoFocus = false,
  onSubmitEditing,
  style,
}: OrchSearchFieldProps) {
  const { colors } = useOrchTheme();
  return (
    <Searchbar
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={colors.onSurfaceVariant}
      autoFocus={autoFocus}
      onSubmitEditing={onSubmitEditing}
      elevation={0}
      style={[
        styles.searchbar,
        {
          backgroundColor: colors.surfaceContainerHigh,
        },
        style,
      ]}
      inputStyle={[OrchTextStyles.bodyMedium, styles.searchInput, { color: colors.onSurface }]}
      icon={({ color }) => (
        <Symbol
          glyph={Symbols.Search}
          size={20}
          color={typeof color === 'string' ? color : colors.onSurfaceVariant}
        />
      )}
      clearIcon={({ color }) => (
        <Symbol
          glyph={Symbols.Close}
          size={18}
          color={typeof color === 'string' ? color : colors.onSurfaceVariant}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  fieldOutline: {
    borderRadius: OrchShapes.medium,
  },
  searchbar: {
    borderRadius: OrchShapes.extraExtraLarge,
    height: 46,
    minHeight: 46,
  },
  searchInput: {
    minHeight: 46,
    paddingVertical: 0,
  },
});
