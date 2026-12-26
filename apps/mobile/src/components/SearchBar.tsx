import { Search, X } from 'lucide-react-native';
import React from 'react';
import { Pressable, View } from 'react-native';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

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
    <View
      className={cn(
        'bg-surface-high h-11.5 flex-row items-center gap-2.5 rounded-full px-3.5',
        className
      )}
    >
      <Icon as={Search} className="text-muted-foreground size-5 shrink-0" />
      <Input
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        autoFocus={autoFocus}
        returnKeyType="search"
        onSubmitEditing={onSubmitEditing}
        autoCapitalize="none"
        autoCorrect={false}
        className="h-full flex-1 border-0 bg-transparent px-0 py-0 text-sm shadow-none"
      />
      {value.length > 0 ? (
        <Pressable
          onPress={() => onChangeText('')}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          className="active:opacity-70"
        >
          <Icon as={X} className="text-muted-foreground size-4.5" />
        </Pressable>
      ) : null}
    </View>
  );
}
