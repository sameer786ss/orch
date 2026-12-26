import React, { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchProgressBar } from '../Progress';
import { OrchSheetHeader } from '../ScreenLayout';
import { useUpdateStore } from '../../data/updateStore';
import { Symbols } from '../../icons/Symbols';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { formatBytes } from '../../utils/formatting';

export function UpdateSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const status = useUpdateStore((s) => s.status);
  const manifest = useUpdateStore((s) => s.manifest);
  const downloadedBytes = useUpdateStore((s) => s.downloadedBytes);
  const totalBytes = useUpdateStore((s) => s.totalBytes);
  const error = useUpdateStore((s) => s.error);
  const startDownload = useUpdateStore((s) => s.startDownload);
  const triggerInstall = useUpdateStore((s) => s.triggerInstall);
  const retry = useUpdateStore((s) => s.retry);
  const markDismissed = useUpdateStore((s) => s.markDismissed);

  const busy = status === 'downloading' || status === 'installing';

  useEffect(() => {
    navigation.setOptions({ gestureEnabled: !busy });
  }, [navigation, busy]);

  useEffect(() => {
    if (!manifest) {
      navigation.goBack();
    }
  }, [manifest, navigation]);

  if (!manifest) return null;

  const progress =
    totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0;

  const handleDismiss = () => {
    if (busy) return;
    markDismissed();
    navigation.goBack();
  };

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: colors.surfaceContainerLow,
          paddingBottom: Math.max(20, insets.bottom + 14),
        },
      ]}
    >
      <OrchSheetHeader
        title={`Orch ${manifest.versionName}`}
        subtitle={`New Android arm64 release (${formatBytes(manifest.sizeBytes || totalBytes)})`}
      />
      <View style={styles.body}>
        {error ? <OrchNotice message={error} tone="error" /> : null}

        {status === 'downloading' ? (
          <View
            style={[
              styles.progressCard,
              { backgroundColor: colors.surfaceContainerHigh },
            ]}
          >
            <View style={styles.progressHeader}>
              <Text
                style={[OrchTextStyles.labelMedium, { color: colors.onSurface }]}
              >
                Downloading APK…
              </Text>
              <Text
                style={[
                  OrchTextStyles.labelSmall,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {formatBytes(downloadedBytes)} /{' '}
                {formatBytes(totalBytes || manifest.sizeBytes)}
              </Text>
            </View>
            <OrchProgressBar progress={progress} />
          </View>
        ) : null}

        {status === 'needs_permission' ? (
          <OrchNotice
            tone="warning"
            message="Enable 'Allow from this source' in Android Settings, then return and tap Install."
          />
        ) : null}

        <View style={styles.actions}>
          {!busy ? (
            <OrchButton label="Later" variant="text" onPress={handleDismiss} />
          ) : null}

          {status === 'ready' || status === 'needs_permission' ? (
            <OrchButton
              label="Install update"
              glyph={Symbols.Download}
              onPress={() => void triggerInstall()}
            />
          ) : status === 'error' ? (
            <OrchButton
              label="Retry"
              glyph={Symbols.Refresh}
              onPress={() => void retry()}
            />
          ) : (
            <OrchButton
              label={
                status === 'downloading'
                  ? 'Downloading…'
                  : status === 'installing'
                    ? 'Installing…'
                    : 'Download & install'
              }
              glyph={Symbols.Download}
              loading={busy}
              disabled={busy}
              onPress={() => void startDownload(false)}
            />
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    paddingTop: 6,
  },
  body: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 14,
  },
  progressCard: {
    borderRadius: OrchShapes.large,
    padding: 14,
    gap: 10,
  },
  progressHeader: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
});
