import React from 'react';
import { SearchField } from 'heroui-native';

export function SearchBar({
  value,
  onChangeText,
  placeholder = 'Search',
  autoFocus = false,
  onSubmitEditing,
  className,
}: {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  onSubmitEditing?: () => void;
  className?: string;
}) {
  return (
    <SearchField value={value} onChange={onChangeText} className={className}>
      <SearchField.Group className="rounded-full">
        <SearchField.SearchIcon />
        <SearchField.Input
          placeholder={placeholder}
          autoFocus={autoFocus}
          returnKeyType="search"
          onSubmitEditing={onSubmitEditing}
          autoCapitalize="none"
          autoCorrect={false}
        />
        <SearchField.ClearButton />
      </SearchField.Group>
    </SearchField>
  );
}
