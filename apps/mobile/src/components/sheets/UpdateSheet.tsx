import React, { useEffect } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { OrchButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchProgressBar } from '../Progress';
import { OrchSheetHeader } from '../ScreenLayout';
import { useUpdateStore } from '../../data/updateStore';
import { Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { formatBytes } from '../../utils/formatting';

export function UpdateSheet() {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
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

  const translateY = useSharedValue(0);
  const busy = status === 'downloading' || status === 'installing';

  useEffect(() => {
    if (sheetVisible) {
      translateY.value = 0;
    }
  }, [sheetVisible, translateY]);

  const panGesture = Gesture.Pan()
    .enabled(!busy)
    .activeOffsetY([8, 999])
    .onUpdate((e) => {
      translateY.value = Math.max(0, e.translationY);
    })
    .onEnd((e) => {
      if (e.translationY > 90 || e.velocityY > 750) {
        translateY.value = withTiming(400, { duration: 180 }, (finished) => {
          if (finished) {
            scheduleOnRN(dismissSheet);
          }
        });
      } else {
        translateY.value = withSpring(0, { damping: 20, stiffness: 260 });
      }
    });

  const sheetAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  if (!manifest || !sheetVisible) return null;

  const progress =
    totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0;

  return (
    <Modal
      visible={sheetVisible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={() => {
        if (!busy) dismissSheet();
      }}
    >
      <View style={styles.overlay}>
        <Pressable
          style={styles.backdrop}
          onPress={() => {
            if (!busy) dismissSheet();
          }}
        />
        <GestureDetector gesture={panGesture}>
          <Animated.View
            style={[
              styles.sheet,
              {
                backgroundColor: colors.surfaceContainerLow,
                paddingBottom: Math.max(20, insets.bottom + 14),
              },
              sheetAnimStyle,
            ]}
          >
            <View
              style={[
                styles.grabber,
                { backgroundColor: colors.outlineVariant },
              ]}
            />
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
                  <OrchButton label="Later" variant="text" onPress={dismissSheet} />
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
          </Animated.View>
        </GestureDetector>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  sheet: {
    borderTopLeftRadius: OrchDimens.SheetTopRadius,
    borderTopRightRadius: OrchDimens.SheetTopRadius,
    paddingTop: 10,
    maxWidth: OrchDimens.ContentMaxWidth,
    width: '100%',
    alignSelf: 'center',
  },
  grabber: {
    width: 34,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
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
