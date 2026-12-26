import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Check, Copy } from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import { Text } from 'react-native';
import { PressableFeedback } from 'heroui-native';
import { Icon } from '@/components/Icon';
import { cn } from '@/lib/utils';

export function CopyButton({
  text,
  label,
  size = 16,
  accessibilityLabel = 'Copy',
  className,
}: {
  text: string;
  label?: string;
  size?: number;
  accessibilityLabel?: string;
  className?: string;
}) {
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

  return (
    <PressableFeedback
      onPress={() => void handlePress()}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={copied ? 'Copied' : accessibilityLabel}
      className={cn(
        'flex-row items-center gap-1 rounded-lg px-1.5 py-1.5',
        className
      )}
    >
      <Icon
        as={copied ? Check : Copy}
        size={size}
        className={copied ? 'text-accent' : 'text-muted'}
      />
      {label ? (
        <Text
          className={cn(
            'text-xs font-medium',
            copied ? 'text-accent' : 'text-muted'
          )}
        >
          {copied ? 'Copied' : label}
        </Text>
      ) : null}
    </PressableFeedback>
  );
}
