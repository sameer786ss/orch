import Constants from 'expo-constants';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchButton, OrchSegmentedControl } from '../Actions';
import { OrchAvatar } from '../Identity';
import { OrchSheetHeader } from '../ScreenLayout';
import { useAuthStore } from '../../data/authStore';
import { useSessionStore } from '../../data/sessionStore';
import { useUpdateStore } from '../../data/updateStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchNative } from '../../native/OrchNative';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme, type ThemeMode } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { openExternalUri } from '../../utils/formatting';

export function AccountSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();

  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const signOut = useAuthStore((s) => s.signOut);

  const themeMode = useSessionStore((s) => s.themeMode);
  const setThemeMode = useSessionStore((s) => s.setThemeMode);
  const showSnackbar = useSessionStore((s) => s.showSnackbar);

  const manifest = useUpdateStore((s) => s.manifest);
  const openUpdateSheet = useUpdateStore((s) => s.openSheet);
  const checkNow = useUpdateStore((s) => s.checkNow);

  const [checkingUpdates, setCheckingUpdates] = useState(false);

  const displayName = profile?.displayName || user?.displayName || 'Orch User';
  const email = profile?.email || user?.email || '';
  const photoUrl = profile?.photoUrl || user?.photoURL || null;
  const appVersion = Constants.expoConfig?.version ?? '';
  const nativeVersionCode = OrchNative.getInstalledVersionCode();
  const versionCode =
    nativeVersionCode > 0
      ? nativeVersionCode
      : Constants.expoConfig?.android?.versionCode;
  const versionLabel = appVersion
    ? `Orch ${appVersion}${versionCode ? ` (${versionCode})` : ''}`
    : 'Orch';

  const closeAndOpenUpdates = () => {
    const unsub = navigation.addListener('transitionEnd', () => {
      unsub();
      openUpdateSheet();
    });
    navigation.goBack();
  };

  const handleUpdatesPress = async () => {
    if (manifest) {
      closeAndOpenUpdates();
      return;
    }
    if (checkingUpdates) return;
    setCheckingUpdates(true);
    try {
      await checkNow(true);
      const { manifest: nextManifest, error } = useUpdateStore.getState();
      if (nextManifest) {
        closeAndOpenUpdates();
      } else if (error) {
        showSnackbar(error);
      } else {
        showSnackbar('You are on the latest version');
      }
    } finally {
      setCheckingUpdates(false);
    }
  };

  const confirmSignOut = () => {
    Alert.alert(
      'Sign out?',
      'You will need to sign in again to access your workspaces and runs.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Sign out',
          style: 'destructive',
          onPress: () => {
            navigation.goBack();
            void signOut();
          },
        },
      ],
    );
  };

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.surfaceContainerLow }]}
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <OrchSheetHeader title="Account" />
      <View style={styles.body}>
        <View
          style={[
            styles.profileCard,
            { backgroundColor: colors.surfaceContainerHigh },
          ]}
        >
          <OrchAvatar
            photoUrl={photoUrl}
            name={displayName}
            email={email}
            size={46}
          />
          <View style={styles.profileText}>
            <Text
              numberOfLines={1}
              style={[OrchTextStyles.titleMedium, { color: colors.onSurface }]}
            >
              {displayName}
            </Text>
            {email ? (
              <Text
                numberOfLines={1}
                style={[
                  OrchTextStyles.bodySmall,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {email}
              </Text>
            ) : null}
          </View>
        </View>

        <View style={styles.section}>
          <Text
            style={[
              OrchTextStyles.labelMedium,
              { color: colors.onSurfaceVariant },
            ]}
          >
            Appearance
          </Text>
          <OrchSegmentedControl<ThemeMode>
            value={themeMode}
            onChange={(next: ThemeMode) => void setThemeMode(next)}
            options={[
              { value: 'system', label: 'Auto', glyph: Symbols.Contrast },
              { value: 'light', label: 'Light', glyph: Symbols.LightMode },
              { value: 'dark', label: 'Dark', glyph: Symbols.DarkMode },
            ]}
          />
        </View>

        <View
          style={[
            styles.menuCard,
            { backgroundColor: colors.surfaceContainerHigh },
          ]}
        >
          <Pressable
            onPress={() => navigation.replace('UsageSheet')}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.menuRow}
          >
            <Symbol glyph={Symbols.Memory} size={20} color={colors.onSurface} />
            <Text
              style={[
                OrchTextStyles.bodyLarge,
                styles.menuLabel,
                { color: colors.onSurface },
              ]}
            >
              Usage & budget
            </Text>
            <Symbol
              glyph={Symbols.ChevronRight}
              size={18}
              color={colors.onSurfaceVariant}
            />
          </Pressable>

          <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />

          <Pressable
            onPress={() => navigation.replace('ToolRulesSheet')}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.menuRow}
          >
            <Symbol glyph={Symbols.Shield} size={20} color={colors.onSurface} />
            <Text
              style={[
                OrchTextStyles.bodyLarge,
                styles.menuLabel,
                { color: colors.onSurface },
              ]}
            >
              Tool approval rules
            </Text>
            <Symbol
              glyph={Symbols.ChevronRight}
              size={18}
              color={colors.onSurfaceVariant}
            />
          </Pressable>

          <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />

          <Pressable
            onPress={() => OrchNative.openAppNotificationSettings()}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.menuRow}
          >
            <Symbol
              glyph={Symbols.Notifications}
              size={20}
              color={colors.onSurface}
            />
            <Text
              style={[
                OrchTextStyles.bodyLarge,
                styles.menuLabel,
                { color: colors.onSurface },
              ]}
            >
              Notifications
            </Text>
            <Symbol
              glyph={Symbols.OpenInNew}
              size={17}
              color={colors.onSurfaceVariant}
            />
          </Pressable>

          <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />

          <Pressable
            onPress={() => void handleUpdatesPress()}
            disabled={checkingUpdates}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.menuRow}
          >
            {checkingUpdates ? (
              <ActivityIndicator size={18} color={colors.primary} />
            ) : (
              <Symbol
                glyph={Symbols.Download}
                size={20}
                color={manifest ? colors.primary : colors.onSurface}
              />
            )}
            <Text
              style={[
                OrchTextStyles.bodyLarge,
                styles.menuLabel,
                { color: manifest ? colors.primary : colors.onSurface },
              ]}
            >
              {checkingUpdates
                ? 'Checking for updates…'
                : manifest
                  ? `Update available (${manifest.versionName})`
                  : 'Check for updates'}
            </Text>
            <Symbol
              glyph={Symbols.ChevronRight}
              size={18}
              color={colors.onSurfaceVariant}
            />
          </Pressable>
        </View>

        <OrchButton
          label="Sign out"
          variant="outlined"
          fullWidth
          glyph={Symbols.Logout}
          onPress={confirmSignOut}
        />

        <View style={styles.footerMeta}>
          <Text
            style={[
              OrchTextStyles.bodySmall,
              { color: colors.onSurfaceVariant },
            ]}
          >
            {versionLabel}
          </Text>
          <View style={styles.legalLinks}>
            <Pressable onPress={() => void openExternalUri('https://orch.live/terms')}>
              <Text
                style={[
                  OrchTextStyles.bodySmall,
                  styles.legalLink,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Terms
              </Text>
            </Pressable>
            <Text
              style={[
                OrchTextStyles.bodySmall,
                { color: colors.onSurfaceVariant },
              ]}
            >
              ·
            </Text>
            <Pressable onPress={() => void openExternalUri('https://orch.live/privacy')}>
              <Text
                style={[
                  OrchTextStyles.bodySmall,
                  styles.legalLink,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Privacy
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  body: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 16,
  },
  profileCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: OrchShapes.extraLarge,
    padding: 14,
  },
  profileText: {
    flex: 1,
    gap: 2,
  },
  section: {
    gap: 8,
  },
  menuCard: {
    borderRadius: OrchShapes.extraLarge,
    overflow: 'hidden',
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  menuLabel: {
    flex: 1,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  footerMeta: {
    alignItems: 'center',
    gap: 4,
    paddingTop: 2,
  },
  legalLinks: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  legalLink: {
    textDecorationLine: 'underline',
  },
});
