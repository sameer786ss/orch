import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Constants from 'expo-constants';
import {
  Bell,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  LogOut,
  Monitor,
  Moon,
  Shield,
  Sun,
} from 'lucide-react-native';
import React, { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Button,
  Card,
  ListGroup,
  Separator,
  Spinner,
  Tabs,
  useThemeColor,
} from 'heroui-native';
import { OrchNative } from '../../../modules/orch-native';
import { Icon } from '@/components/Icon';
import { useAuthStore } from '@/data/authStore';
import { useSessionStore } from '@/data/sessionStore';
import { useUpdateStore } from '@/data/updateStore';
import type { ThemeMode } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';
import { openExternalUri } from '@/utils/formatting';
import { showConfirmDialog } from '../ConfirmDialog';
import { NoticeBanner } from '../NoticeBanner';
import { SheetHeader } from '../SheetHeader';
import { UserAvatar } from '../UserAvatar';

export function AccountSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();
  const accentColor = useThemeColor('accent');

  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const signOut = useAuthStore((s) => s.signOut);

  const themeMode = useSessionStore((s) => s.themeMode);
  const setThemeMode = useSessionStore((s) => s.setThemeMode);

  const manifest = useUpdateStore((s) => s.manifest);
  const checkNow = useUpdateStore((s) => s.checkNow);

  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateNotice, setUpdateNotice] = useState<{
    message: string;
    tone: 'info' | 'error';
  } | null>(null);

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

  const openUpdateSheet = () => {
    navigation.replace('UpdateSheet');
  };

  const handleUpdatesPress = async () => {
    if (manifest) {
      openUpdateSheet();
      return;
    }
    if (checkingUpdates) return;
    setCheckingUpdates(true);
    setUpdateNotice(null);
    try {
      await checkNow(true);
      const { manifest: nextManifest, error } = useUpdateStore.getState();
      if (nextManifest) {
        openUpdateSheet();
      } else if (error) {
        setUpdateNotice({ message: error, tone: 'error' });
      } else {
        setUpdateNotice({ message: 'You are on the latest version.', tone: 'info' });
      }
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleRequestSignOut = () => {
    showConfirmDialog({
      title: 'Sign out?',
      description: 'You will need to sign in again to access your workspaces and runs.',
      confirmLabel: 'Sign out',
      destructive: true,
      onConfirm: () => {
        navigation.goBack();
        void signOut();
      },
    });
  };

  return (
    <ScrollView
      className="bg-overlay flex-1"
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <SheetHeader title="Account" />
      <View className="gap-4 px-5">
        <Card className="rounded-2xl p-3.5">
          <Card.Body className="flex-row items-center gap-3 p-0">
            <UserAvatar
              photoUrl={photoUrl}
              name={displayName}
              email={email}
              size={46}
            />
            <View className="flex-1 gap-0.5">
              <Text numberOfLines={1} className="text-foreground text-base font-semibold">
                {displayName}
              </Text>
              {email ? (
                <Text numberOfLines={1} className="text-muted text-xs">
                  {email}
                </Text>
              ) : null}
            </View>
          </Card.Body>
        </Card>

        <View className="gap-2">
          <Text className="text-muted text-xs font-medium">
            Appearance
          </Text>
          <Tabs
            variant="primary"
            value={themeMode}
            onValueChange={(next) => void setThemeMode(next as ThemeMode)}
          >
            <Tabs.List className="w-full">
              <Tabs.Indicator />
              {(
                [
                  { value: 'system', label: 'Auto', icon: Monitor },
                  { value: 'light', label: 'Light', icon: Sun },
                  { value: 'dark', label: 'Dark', icon: Moon },
                ] as const
              ).map((opt) => {
                const active = themeMode === opt.value;
                return (
                  <Tabs.Trigger
                    key={opt.value}
                    value={opt.value}
                    className="flex-1 flex-row gap-1.5"
                  >
                    <Icon
                      as={opt.icon}
                      className={cn(
                        'size-4',
                        active ? 'text-accent' : 'text-muted',
                      )}
                    />
                    <Tabs.Label>{opt.label}</Tabs.Label>
                  </Tabs.Trigger>
                );
              })}
            </Tabs.List>
          </Tabs>
        </View>

        <ListGroup className="rounded-2xl">
          <ListGroup.Item onPress={() => navigation.replace('UsageSheet')}>
            <ListGroup.ItemPrefix>
              <Icon as={Cpu} className="text-foreground size-5" />
            </ListGroup.ItemPrefix>
            <ListGroup.ItemContent>
              <ListGroup.ItemTitle>Usage & budget</ListGroup.ItemTitle>
            </ListGroup.ItemContent>
            <ListGroup.ItemSuffix>
              <Icon as={ChevronRight} className="text-muted size-4.5" />
            </ListGroup.ItemSuffix>
          </ListGroup.Item>

          <Separator />

          <ListGroup.Item onPress={() => navigation.replace('ToolRulesSheet')}>
            <ListGroup.ItemPrefix>
              <Icon as={Shield} className="text-foreground size-5" />
            </ListGroup.ItemPrefix>
            <ListGroup.ItemContent>
              <ListGroup.ItemTitle>Tool approval rules</ListGroup.ItemTitle>
            </ListGroup.ItemContent>
            <ListGroup.ItemSuffix>
              <Icon as={ChevronRight} className="text-muted size-4.5" />
            </ListGroup.ItemSuffix>
          </ListGroup.Item>

          <Separator />

          <ListGroup.Item onPress={() => OrchNative.openAppNotificationSettings()}>
            <ListGroup.ItemPrefix>
              <Icon as={Bell} className="text-foreground size-5" />
            </ListGroup.ItemPrefix>
            <ListGroup.ItemContent>
              <ListGroup.ItemTitle>Notifications</ListGroup.ItemTitle>
            </ListGroup.ItemContent>
            <ListGroup.ItemSuffix>
              <Icon as={ExternalLink} className="text-muted size-4" />
            </ListGroup.ItemSuffix>
          </ListGroup.Item>

          <Separator />

          <ListGroup.Item
            onPress={() => void handleUpdatesPress()}
            disabled={checkingUpdates}
          >
            <ListGroup.ItemPrefix>
              {checkingUpdates ? (
                <Spinner size="sm" color={accentColor} />
              ) : (
                <Icon
                  as={Download}
                  className={cn('size-5', manifest ? 'text-accent' : 'text-foreground')}
                />
              )}
            </ListGroup.ItemPrefix>
            <ListGroup.ItemContent>
              <ListGroup.ItemTitle
                className={manifest ? 'text-accent font-medium' : undefined}
              >
                {checkingUpdates
                  ? 'Checking for updates…'
                  : manifest
                    ? `Update available (${manifest.versionName})`
                    : 'Check for updates'}
              </ListGroup.ItemTitle>
            </ListGroup.ItemContent>
            <ListGroup.ItemSuffix>
              <Icon as={ChevronRight} className="text-muted size-4.5" />
            </ListGroup.ItemSuffix>
          </ListGroup.Item>
        </ListGroup>

        {updateNotice ? (
          <NoticeBanner
            message={updateNotice.message}
            tone={updateNotice.tone}
            actionLabel="Dismiss"
            onAction={() => setUpdateNotice(null)}
          />
        ) : null}

        <Button
          variant="outline"
          size="md"
          className="w-full"
          onPress={handleRequestSignOut}
        >
          <Icon as={LogOut} className="text-foreground size-4.5" />
          <Button.Label>Sign out</Button.Label>
        </Button>

        <View className="items-center gap-1 pt-0.5">
          <Text className="text-muted text-xs">{versionLabel}</Text>
          <View className="flex-row items-center gap-2">
            <Pressable onPress={() => void openExternalUri('https://orch.live/terms')}>
              <Text className="text-muted text-xs underline">Terms</Text>
            </Pressable>
            <Text className="text-muted text-xs">·</Text>
            <Pressable onPress={() => void openExternalUri('https://orch.live/privacy')}>
              <Text className="text-muted text-xs underline">Privacy</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </ScrollView>
  );
}
