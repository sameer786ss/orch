import Constants from 'expo-constants';
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Divider, Surface, Text } from 'react-native-paper';
import { OrchButton, OrchSegmentedControl } from '../Actions';
import { OrchAvatar } from '../Identity';
import { OrchConfirmSheet, OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useAuthStore } from '../../data/authStore';
import { useSessionStore } from '../../data/sessionStore';
import { useUpdateStore } from '../../data/updateStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchNative } from '../../native/OrchNative';
import { OrchDimens, OrchShapes, useOrchTheme, type ThemeMode } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { openExternalUri } from '../../utils/formatting';

export function AccountSheet({
  visible,
  onDismiss,
  onOpenUsage,
  onOpenToolRules,
}: {
  visible: boolean;
  onDismiss: () => void;
  onOpenUsage: () => void;
  onOpenToolRules: () => void;
}) {
  const { colors } = useOrchTheme();
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const signOut = useAuthStore((s) => s.signOut);

  const themeMode = useSessionStore((s) => s.themeMode);
  const setThemeMode = useSessionStore((s) => s.setThemeMode);
  const showSnackbar = useSessionStore((s) => s.showSnackbar);

  const manifest = useUpdateStore((s) => s.manifest);
  const openUpdateSheet = useUpdateStore((s) => s.openSheet);
  const checkNow = useUpdateStore((s) => s.checkNow);

  const [confirmSignOut, setConfirmSignOut] = useState(false);

  const displayName = profile?.displayName || user?.displayName || 'Orch User';
  const email = profile?.email || user?.email || '';
  const photoUrl = profile?.photoUrl || user?.photoURL || null;
  const appVersion = Constants.expoConfig?.version ?? '';
  const versionCode = Constants.expoConfig?.android?.versionCode;
  const versionLabel = appVersion
    ? `Orch ${appVersion}${versionCode ? ` (${versionCode})` : ''}`
    : 'Orch';

  return (
    <>
      <OrchSheet visible={visible} onDismiss={onDismiss} scrollable>
        <OrchSheetHeader title="Account" />
        <View style={styles.body}>
          <Surface
            elevation={0}
            backgroundColor={colors.surfaceContainerHigh}
            borderRadius={OrchShapes.extraLarge}
            style={styles.profileCard}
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
          </Surface>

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
                { value: 'system', label: 'Auto', glyph: Symbols.BrightnessAuto },
                { value: 'light', label: 'Light', glyph: Symbols.LightMode },
                { value: 'dark', label: 'Dark', glyph: Symbols.DarkMode },
              ]}
            />
          </View>

          <Surface
            elevation={0}
            backgroundColor={colors.surfaceContainerHigh}
            borderRadius={OrchShapes.extraLarge}
            style={styles.menuCard}
          >
            <Pressable
              onPress={() => {
                onDismiss();
                onOpenUsage();
              }}
              style={styles.menuRow}
            >
              <Symbol glyph={Symbols.BarChart} size={20} color={colors.onSurface} />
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

            <Divider style={{ backgroundColor: colors.outlineVariant }} />

            <Pressable
              onPress={() => {
                onDismiss();
                onOpenToolRules();
              }}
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

            <Divider style={{ backgroundColor: colors.outlineVariant }} />

            <Pressable
              onPress={() => {
                OrchNative.openAppNotificationSettings();
              }}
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

            <Divider style={{ backgroundColor: colors.outlineVariant }} />

            <Pressable
              onPress={() => {
                if (manifest) {
                  onDismiss();
                  openUpdateSheet();
                } else {
                  void checkNow(true).then(() => {
                    const { manifest: m, error: err } = useUpdateStore.getState();
                    if (m) {
                      onDismiss();
                      openUpdateSheet();
                    } else if (err) {
                      showSnackbar(err);
                    } else {
                      showSnackbar('You are on the latest version');
                    }
                  });
                }
              }}
              style={styles.menuRow}
            >
              <Symbol
                glyph={Symbols.Downloading}
                size={20}
                color={manifest ? colors.primary : colors.onSurface}
              />
              <Text
                style={[
                  OrchTextStyles.bodyLarge,
                  styles.menuLabel,
                  { color: manifest ? colors.primary : colors.onSurface },
                ]}
              >
                {manifest
                  ? `Update available (${manifest.versionName})`
                  : 'Check for updates'}
              </Text>
              <Symbol
                glyph={Symbols.ChevronRight}
                size={18}
                color={colors.onSurfaceVariant}
              />
            </Pressable>
          </Surface>

          <OrchButton
            label="Sign out"
            variant="outlined"
            fullWidth
            glyph={Symbols.Logout}
            onPress={() => setConfirmSignOut(true)}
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
      </OrchSheet>

      <OrchConfirmSheet
        visible={confirmSignOut}
        title="Sign out?"
        body="You will need to sign in again to access your workspaces and runs."
        confirmLabel="Sign out"
        confirmVariant="danger"
        onConfirm={() => {
          setConfirmSignOut(false);
          onDismiss();
          void signOut();
        }}
        onDismiss={() => setConfirmSignOut(false)}
      />
    </>
  );
}

const styles = StyleSheet.create({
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
