import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Download, RefreshCw } from 'lucide-react-native';
import React, { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Progress } from '@/components/ui/progress';
import { Text } from '@/components/ui/text';
import { useUpdateStore } from '@/data/updateStore';
import type { RootStackParamList } from '@/navigation/types';
import { formatBytes } from '@/utils/formatting';
import { NoticeBanner } from '../NoticeBanner';
import { SheetHeader } from '../SheetHeader';

export function UpdateSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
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

  const progressPct =
    totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)) : 0;

  const handleDismiss = () => {
    if (busy) return;
    markDismissed();
    navigation.goBack();
  };

  return (
    <View
      className="bg-popover pt-1.5"
      style={{ paddingBottom: Math.max(20, insets.bottom + 14) }}
    >
      <SheetHeader
        title={`Orch ${manifest.versionName}`}
        subtitle={`New Android arm64 release (${formatBytes(manifest.sizeBytes || totalBytes)})`}
      />
      <View className="gap-3.5 px-5">
        {error ? <NoticeBanner message={error} tone="error" /> : null}

        {status === 'downloading' ? (
          <Card className="bg-surface-high gap-2.5 rounded-2xl border-0 p-3.5 shadow-none">
            <View className="w-full flex-row items-center justify-between">
              <Text className="text-foreground text-xs font-medium">
                Downloading APK…
              </Text>
              <Text className="text-muted-foreground text-xs">
                {formatBytes(downloadedBytes)} /{' '}
                {formatBytes(totalBytes || manifest.sizeBytes)}
              </Text>
            </View>
            <Progress value={progressPct} className="bg-surface-highest h-1.5" />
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
            <Button variant="ghost" className="rounded-full" onPress={handleDismiss}>
              <Text className="text-primary">Later</Text>
            </Button>
          ) : null}

          {status === 'ready' || status === 'needs_permission' ? (
            <Button className="rounded-full" onPress={() => void triggerInstall()}>
              <Icon as={Download} className="text-primary-foreground size-4" />
              <Text>Install update</Text>
            </Button>
          ) : status === 'error' ? (
            <Button className="rounded-full" onPress={() => void retry()}>
              <Icon as={RefreshCw} className="text-primary-foreground size-4" />
              <Text>Retry</Text>
            </Button>
          ) : (
            <Button
              className="rounded-full"
              disabled={busy}
              onPress={() => void startDownload(false)}
            >
              {busy ? (
                <ActivityIndicator size={16} colorClassName="text-primary-foreground" />
              ) : (
                <Icon as={Download} className="text-primary-foreground size-4" />
              )}
              <Text>
                {status === 'downloading'
                  ? 'Downloading…'
                  : status === 'installing'
                    ? 'Installing…'
                    : 'Download & install'}
              </Text>
            </Button>
          )}
        </View>
      </View>
    </View>
  );
}
