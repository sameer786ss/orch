import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchIconButton } from './Actions';
import { OrchAvatar } from './Identity';
import { useAuthStore } from '../data/authStore';
import { Symbols } from '../icons/Symbols';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export function useNowMillis(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

export function HomeHeader({
  title,
  onOpenSearch,
  onOpenAccount,
  onOpenUpdates,
  hasUpdate = false,
}: {
  title: string;
  onOpenSearch: () => void;
  onOpenAccount: () => void;
  onOpenUpdates?: () => void;
  hasUpdate?: boolean;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);

  return (
    <View
      style={[
        styles.topBar,
        {
          backgroundColor: colors.background,
          paddingTop: insets.top,
          paddingLeft: Math.max(OrchDimens.PageGutter, insets.left + 16),
          paddingRight: Math.max(14, insets.right + 14),
        },
      ]}
    >
      <View style={styles.topBarInner}>
        <Text
          numberOfLines={1}
          style={[OrchTextStyles.titleLarge, { color: colors.onBackground, flex: 1 }]}
        >
          {title}
        </Text>
        <View style={styles.topActions}>
          {hasUpdate && onOpenUpdates ? (
            <OrchIconButton
              glyph={Symbols.Download}
              variant="tonal"
              color={colors.primary}
              accessibilityLabel="App update available"
              onPress={onOpenUpdates}
            />
          ) : null}
          <OrchIconButton
            glyph={Symbols.Search}
            accessibilityLabel="Search"
            onPress={onOpenSearch}
          />
          <Pressable
            onPress={onOpenAccount}
            accessibilityRole="button"
            accessibilityLabel="Account"
            hitSlop={6}
            style={styles.avatarTap}
          >
            <OrchAvatar
              photoUrl={profile?.photoUrl ?? user?.photoURL}
              name={profile?.displayName ?? user?.displayName}
              email={profile?.email ?? user?.email}
              size={34}
            />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export function LargeTitle({
  title,
  trailing,
}: {
  title: string;
  trailing?: React.ReactNode;
}) {
  const { colors } = useOrchTheme();
  return (
    <View style={styles.largeTitleRow}>
      <Text style={[OrchTextStyles.displaySmall, { color: colors.onBackground }]}>
        {title}
      </Text>
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    width: '100%',
  },
  topBarInner: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  avatarTap: {
    marginLeft: 4,
    borderRadius: 20,
  },
  largeTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 4,
    paddingBottom: 14,
  },
});
