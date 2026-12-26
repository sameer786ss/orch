import React from 'react';
import { Text } from 'react-native';
import { Avatar } from 'heroui-native';
import { cn } from '@/lib/utils';

export function UserAvatar({
  photoUrl,
  name,
  email,
  size = 38,
  className,
}: {
  photoUrl?: string | null;
  name?: string | null;
  email?: string | null;
  size?: number;
  className?: string;
}) {
  const initialSource = (name?.trim() || email?.trim() || '?')[0]?.toUpperCase() ?? '?';
  const cleanUrl = photoUrl?.trim();

  return (
    <Avatar
      alt={name?.trim() || email?.trim() || 'User avatar'}
      color="default"
      style={{ width: size, height: size }}
      className={cn('bg-avatar', className)}
    >
      {cleanUrl ? <Avatar.Image source={{ uri: cleanUrl }} /> : null}
      <Avatar.Fallback className="bg-avatar">
        <Text
          className="text-white font-semibold"
          style={{ fontSize: Math.max(12, Math.round(size * 0.42)) }}
        >
          {initialSource}
        </Text>
      </Avatar.Fallback>
    </Avatar>
  );
}
