import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import { OrchButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchWavyProgress } from '../Progress';
import { OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useUpdateStore } from '../../data/updateStore';
import { Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { formatBytes } from '../../utils/formatting';

export function UpdateSheet() {
  const { colors } = useOrchTheme();
  const status = useUpdateStore((s) => s.status);
  const sheetVisible = useUpdateStore((s) => s.sheetVisible);
  const manifest = useUpdateStore((s) => s.manifest);
  const downloadedBytes = useUpdateStore((s) => s.downloadedBytes);
  const totalBytes = useUpdateStore((s) => s.totalBytes);
  const error = useUpdateStore((s) => s.error);
  const startDownload = useUpdateStore((s) => s.startDownload);
  const triggerInstall = useUpdateStore((s) => s.triggerInstall);
  const retry = useUpdateStore((s) => s.retry);
  const dismissSheet = useUpdateStore((s) => s.dismissSheet);

  if (!manifest) return null;

  const progress =
    totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0;

  return (
    <OrchSheet visible={sheetVisible} onDismiss={dismissSheet}>
      <OrchSheetHeader
        title={`Orch ${manifest.versionName}`}
        subtitle={`New Android arm64 release (${formatBytes(manifest.sizeBytes || totalBytes)})`}
      />
      <View style={styles.body}>
        {error ? <OrchNotice message={error} tone="error" /> : null}

        {status === 'downloading' ? (
          <Surface
            elevation={0}
            backgroundColor={colors.surfaceContainerHigh}
            borderRadius={OrchShapes.large}
            style={styles.progressCard}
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
            <OrchWavyProgress progress={progress} />
          </Surface>
        ) : null}

        {status === 'needs_permission' ? (
          <OrchNotice
            tone="warning"
            message="Enable 'Allow from this source' in Android Settings, then return and tap Install."
          />
        ) : null}

        <View style={styles.actions}>
          {status !== 'downloading' && status !== 'installing' ? (
            <OrchButton label="Later" variant="text" onPress={dismissSheet} />
          ) : null}

          {status === 'ready' || status === 'needs_permission' ? (
            <OrchButton
              label="Install update"
              glyph={Symbols.Downloading}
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
              glyph={Symbols.Downloading}
              loading={status === 'downloading' || status === 'installing'}
              disabled={status === 'downloading' || status === 'installing'}
              onPress={() => void startDownload(false)}
            />
          )}
        </View>
      </View>
    </OrchSheet>
  );
}

const styles = StyleSheet.create({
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
