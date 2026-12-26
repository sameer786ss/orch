import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Appbar, NavigationBar, Text } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchIconButton } from './Actions';
import { OrchAvatar } from './Identity';
import { useAuthStore } from '../data/authStore';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export type HomeTab = 'runs' | 'workspaces' | 'connectors';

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

export function HomeTopBar({
  onOpenSearch,
  onOpenAccount,
  onOpenUpdates,
  hasUpdate = false,
}: {
  onOpenSearch: () => void;
  onOpenAccount: () => void;
  onOpenUpdates?: () => void;
  hasUpdate?: boolean;
}) {
  const { colors } = useOrchTheme();
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);

  return (
    <Appbar.Header
      mode="small"
      elevated={false}
      theme={{ colors: { surface: colors.background } }}
      style={styles.topBar}
    >
      <View style={styles.brandSpacer} />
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
    </Appbar.Header>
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

export function LauncherPill({
  placeholder = 'New run',
  onPress,
  onAttachPress,
}: {
  placeholder?: string;
  onPress: () => void;
  onAttachPress?: () => void;
}) {
  const { colors } = useOrchTheme();
  return (
    <View style={styles.launcherOuter}>
      <View
        style={[
          styles.launcherPill,
          {
            backgroundColor: colors.surfaceContainerHigh,
            borderColor: colors.outlineVariant,
          },
        ]}
      >
        <Pressable
          onPress={onPress}
          style={styles.launcherTap}
          accessibilityRole="button"
          accessibilityLabel={placeholder}
        >
          <Symbol glyph={Symbols.Add} size={20} color={colors.primary} />
          <Text
            style={[
              OrchTextStyles.bodyLarge,
              { color: colors.onSurfaceVariant },
            ]}
          >
            {placeholder}
          </Text>
        </Pressable>
        {onAttachPress ? (
          <OrchIconButton
            glyph={Symbols.ArrowUpward}
            variant="filled"
            size="extra-small"
            accessibilityLabel="Start new chat"
            onPress={onAttachPress}
          />
        ) : null}
      </View>
    </View>
  );
}

const HOME_TABS: Array<{
  key: HomeTab;
  title: string;
  glyph: string;
}> = [
  { key: 'runs', title: 'Runs', glyph: Symbols.Stacks },
  { key: 'workspaces', title: 'Workspaces', glyph: Symbols.DeployedCode },
  { key: 'connectors', title: 'Apps', glyph: Symbols.Extension },
];

export function OrchTabBar({
  activeTab,
  onSelectTab,
}: {
  activeTab: HomeTab;
  onSelectTab: (tab: HomeTab) => void;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const index = Math.max(0, HOME_TABS.findIndex((r) => r.key === activeTab));

  return (
    <NavigationBar
      navigationState={{ index, routes: HOME_TABS }}
      onTabPress={({ route }) => onSelectTab(route.key as HomeTab)}
      style={[
        styles.navBar,
        {
          backgroundColor: colors.surfaceContainerLow,
          borderTopColor: colors.outlineVariant,
          paddingBottom: Math.max(0, insets.bottom),
          height: 68 + insets.bottom,
        },
      ]}
      activeIndicatorStyle={{ backgroundColor: colors.primaryContainer }}
      renderIcon={({ route, focused }) => (
        <Symbol
          glyph={(route as (typeof HOME_TABS)[number]).glyph}
          size={22}
          filled={focused}
          color={focused ? colors.primary : colors.onSurfaceVariant}
        />
      )}
      renderLabel={({ route, focused }) => (
        <Text
          style={[
            OrchTextStyles.labelSmall,
            {
              color: focused ? colors.onSurface : colors.onSurfaceVariant,
              fontVariationSettings: focused ? "'wght' 600" : "'wght' 500",
            } as object,
          ]}
        >
          {route.title}
        </Text>
      )}
    />
  );
}

const styles = StyleSheet.create({
  topBar: {
    paddingHorizontal: 14,
    elevation: 0,
  },
  brandSpacer: {
    flex: 1,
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
    paddingTop: 2,
    paddingBottom: 14,
  },
  launcherOuter: {
    paddingHorizontal: OrchDimens.DockGutter,
    paddingTop: 6,
    paddingBottom: 8,
    maxWidth: OrchDimens.DockMaxWidth,
    width: '100%',
    alignSelf: 'center',
  },
  launcherPill: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: OrchShapes.extraExtraLarge,
    borderWidth: 1,
    paddingLeft: 16,
    paddingRight: 8,
    height: 52,
  },
  launcherTap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: '100%',
  },
  navBar: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
