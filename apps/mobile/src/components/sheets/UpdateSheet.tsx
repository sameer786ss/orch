import { useNavigation, usePreventRemove } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Download, RefreshCw } from 'lucide-react-native';
import React, { useEffect } from 'react';
import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Card, Spinner, useThemeColor } from 'heroui-native';
import { Icon } from '@/components/Icon';
import { ProgressBar } from '@/components/ProgressBar';
import { useUpdateStore } from '@/data/updateStore';
import type { RootStackParamList } from '@/navigation/types';
import { formatBytes } from '@/utils/formatting';
import { NoticeBanner } from '../NoticeBanner';
import { SheetHeader } from '../SheetHeader';

export function UpdateSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const accentForeground = useThemeColor('accent-foreground');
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

  usePreventRemove(busy, () => {});

  useEffect(() => {
    if (!manifest) {
      navigation.goBack();
    }
  }, [manifest, navigation]);

  if (!manifest) return null;

  const progressPct =
    totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;

  const handleDismiss = () => {
    if (busy) return;
    markDismissed();
    navigation.goBack();
  };

  return (
    <View
      className="bg-overlay pt-1.5"
      style={{ paddingBottom: Math.max(20, insets.bottom + 14) }}
    >
      <SheetHeader
        title={`Orch ${manifest.versionName}`}
        subtitle={`New Android arm64 release (${formatBytes(manifest.sizeBytes || totalBytes)})`}
      />
      <View className="gap-3.5 px-5">
        {error ? <NoticeBanner message={error} tone="error" /> : null}

        {status === 'downloading' ? (
          <Card className="rounded-2xl p-3.5">
            <Card.Body className="gap-2 p-0">
              <View className="w-full flex-row items-center justify-between">
                <Text className="text-foreground text-xs font-medium">
                  Downloading APK…
                </Text>
                <Text className="text-muted text-xs">
                  {formatBytes(downloadedBytes)} /{' '}
                  {formatBytes(totalBytes || manifest.sizeBytes)}
                </Text>
              </View>
              <ProgressBar value={progressPct} className="bg-surface-tertiary h-1.5" />
            </Card.Body>
          </Card>
        ) : null}

        {status === 'needs_permission' ? (
          <NoticeBanner
            tone="warning"
            message="Enable 'Allow from this source' in Android Settings, then return and tap Install."
          />
        ) : null}

        <View className="flex-row justify-end gap-2">
          {!busy ? (
            <Button variant="ghost" onPress={handleDismiss}>
              <Button.Label className="text-accent">Later</Button.Label>
            </Button>
          ) : null}

          {status === 'ready' || status === 'needs_permission' ? (
            <Button variant="primary" onPress={() => void triggerInstall()}>
              <Icon as={Download} className="text-accent-foreground size-4" />
              <Button.Label>Install update</Button.Label>
            </Button>
          ) : status === 'error' ? (
            <Button variant="primary" onPress={() => void retry()}>
              <Icon as={RefreshCw} className="text-accent-foreground size-4" />
              <Button.Label>Retry</Button.Label>
            </Button>
          ) : (
            <Button
              variant="primary"
              isDisabled={busy}
              onPress={() => void startDownload(false)}
            >
              {busy ? (
                <Spinner size="sm" color={accentForeground} />
              ) : (
                <Icon as={Download} className="text-accent-foreground size-4" />
              )}
              <Button.Label>
                {status === 'downloading'
                  ? 'Downloading…'
                  : status === 'installing'
                    ? 'Installing…'
                    : 'Download & install'}
              </Button.Label>
            </Button>
          )}
        </View>
      </View>
    </View>
  );
}
