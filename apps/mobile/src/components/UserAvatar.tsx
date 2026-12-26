import React from 'react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Text } from '@/components/ui/text';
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
      style={{ width: size, height: size }}
      className={cn('bg-avatar', className)}
    >
      {cleanUrl ? <AvatarImage source={{ uri: cleanUrl }} /> : null}
      <AvatarFallback className="bg-avatar">
        <Text
          className="text-foreground font-semibold"
          style={{ fontSize: Math.max(12, Math.round(size * 0.42)) }}
        >
          {initialSource}
        </Text>
      </AvatarFallback>
    </Avatar>
  );
}
