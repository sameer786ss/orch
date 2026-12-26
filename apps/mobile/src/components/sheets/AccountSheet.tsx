import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Divider, Surface, Text } from 'react-native-paper';
import { OrchButton, OrchSegmentedControl } from '../Actions';
import { OrchAvatar } from '../Identity';
import { OrchConfirmSheet, OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useAppStore } from '../../data/appStore';
import { useAuthStore } from '../../data/authStore';
import { useUpdateStore } from '../../data/updateStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchNative } from '../../native/OrchNative';
import { OrchDimens, OrchShapes, useOrchTheme, type ThemeMode } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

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
  const { user, profile, signOut, deleteAccount } = useAuthStore();
  const { themeMode, setThemeMode, showSnackbar } = useAppStore();
  const { manifest, openSheet: openUpdateSheet, checkNow } = useUpdateStore();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const displayName = profile?.displayName || user?.displayName || 'Orch User';
  const email = profile?.email || user?.email || '';
  const photoUrl = profile?.photoUrl || user?.photoURL || null;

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
                    const m = useUpdateStore.getState().manifest;
                    if (!m && !useUpdateStore.getState().error) {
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

          <View style={styles.footerActions}>
            <OrchButton
              label="Sign out"
              variant="outlined"
              fullWidth
              glyph={Symbols.Logout}
              onPress={() => {
                onDismiss();
                void signOut();
              }}
            />
            <OrchButton
              label="Delete account"
              variant="text"
              fullWidth
              onPress={() => setConfirmDelete(true)}
            />
          </View>
        </View>
      </OrchSheet>

      <OrchConfirmSheet
        visible={confirmDelete}
        title="Delete account?"
        body="This permanently signs out and deletes your Orch account session."
        confirmLabel="Delete account"
        confirmVariant="danger"
        busy={deleting}
        onConfirm={() => {
          setDeleting(true);
          void deleteAccount()
            .catch((e) => {
              showSnackbar(
                e instanceof Error ? e.message : 'Failed to delete account',
              );
            })
            .finally(() => {
              setDeleting(false);
              setConfirmDelete(false);
              onDismiss();
            });
        }}
        onDismiss={() => setConfirmDelete(false)}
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
  footerActions: {
    gap: 6,
    paddingTop: 4,
  },
});
