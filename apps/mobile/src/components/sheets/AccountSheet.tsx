import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { PortalHost } from '@rn-primitives/portal';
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
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchNative } from '../../../modules/orch-native';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/data/authStore';
import { useSessionStore } from '@/data/sessionStore';
import { useUpdateStore } from '@/data/updateStore';
import type { ThemeMode } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';
import { openExternalUri } from '@/utils/formatting';
import { InlineConfirmDialog } from '../ConfirmDialog';
import { SheetHeader } from '../SheetHeader';
import { UserAvatar } from '../UserAvatar';

export function AccountSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();

  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const signOut = useAuthStore((s) => s.signOut);

  const themeMode = useSessionStore((s) => s.themeMode);
  const setThemeMode = useSessionStore((s) => s.setThemeMode);
  const showSnackbar = useSessionStore((s) => s.showSnackbar);

  const manifest = useUpdateStore((s) => s.manifest);
  const checkNow = useUpdateStore((s) => s.checkNow);

  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = useState(false);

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
    try {
      await checkNow(true);
      const { manifest: nextManifest, error } = useUpdateStore.getState();
      if (nextManifest) {
        openUpdateSheet();
      } else if (error) {
        showSnackbar(error);
      } else {
        showSnackbar('You are on the latest version');
      }
    } finally {
      setCheckingUpdates(false);
    }
  };

  return (
    <View className="bg-popover flex-1">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{
          paddingTop: 6,
          paddingBottom: Math.max(24, insets.bottom + 14),
        }}
        showsVerticalScrollIndicator={false}
      >
        <SheetHeader title="Account" />
        <View className="gap-4 px-5">
          <Card className="bg-surface-high flex-row items-center gap-3 rounded-3xl border-0 p-3.5 shadow-none">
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
                <Text numberOfLines={1} className="text-muted-foreground text-xs">
                  {email}
                </Text>
              ) : null}
            </View>
          </Card>

          <View className="gap-2">
            <Text className="text-muted-foreground text-xs font-medium">
              Appearance
            </Text>
            <Tabs
              value={themeMode}
              onValueChange={(next) => void setThemeMode(next as ThemeMode)}
            >
              <TabsList className="bg-surface-high border-border h-11 w-full rounded-full border p-1">
                {(
                  [
                    { value: 'system', label: 'Auto', icon: Monitor },
                    { value: 'light', label: 'Light', icon: Sun },
                    { value: 'dark', label: 'Dark', icon: Moon },
                  ] as const
                ).map((opt) => {
                  const active = themeMode === opt.value;
                  return (
                    <TabsTrigger
                      key={opt.value}
                      value={opt.value}
                      className={cn(
                        'flex-1 rounded-full py-1.5',
                        active && 'bg-primary-container border-transparent'
                      )}
                    >
                      <Icon
                        as={opt.icon}
                        className={cn(
                          'size-4',
                          active
                            ? 'text-primary-container-foreground'
                            : 'text-muted-foreground'
                        )}
                      />
                      <Text
                        className={cn(
                          'text-xs font-medium',
                          active ? 'text-foreground' : 'text-muted-foreground'
                        )}
                      >
                        {opt.label}
                      </Text>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          </View>

          <Card className="bg-surface-high gap-0 overflow-hidden rounded-3xl border-0 py-0 shadow-none">
            <Pressable
              onPress={() => navigation.replace('UsageSheet')}
              className="flex-row items-center gap-3 px-4 py-3.5 active:opacity-80"
            >
              <Icon as={Cpu} className="text-foreground size-5" />
              <Text className="text-foreground flex-1 text-[15.5px]">
                Usage & budget
              </Text>
              <Icon as={ChevronRight} className="text-muted-foreground size-4.5" />
            </Pressable>

            <Separator />

            <Pressable
              onPress={() => navigation.replace('ToolRulesSheet')}
              className="flex-row items-center gap-3 px-4 py-3.5 active:opacity-80"
            >
              <Icon as={Shield} className="text-foreground size-5" />
              <Text className="text-foreground flex-1 text-[15.5px]">
                Tool approval rules
              </Text>
              <Icon as={ChevronRight} className="text-muted-foreground size-4.5" />
            </Pressable>

            <Separator />

            <Pressable
              onPress={() => OrchNative.openAppNotificationSettings()}
              className="flex-row items-center gap-3 px-4 py-3.5 active:opacity-80"
            >
              <Icon as={Bell} className="text-foreground size-5" />
              <Text className="text-foreground flex-1 text-[15.5px]">
                Notifications
              </Text>
              <Icon as={ExternalLink} className="text-muted-foreground size-4" />
            </Pressable>

            <Separator />

            <Pressable
              onPress={() => void handleUpdatesPress()}
              disabled={checkingUpdates}
              className="flex-row items-center gap-3 px-4 py-3.5 active:opacity-80"
            >
              {checkingUpdates ? (
                <ActivityIndicator size={18} colorClassName="text-primary" />
              ) : (
                <Icon
                  as={Download}
                  className={cn(
                    'size-5',
                    manifest ? 'text-primary' : 'text-foreground'
                  )}
                />
              )}
              <Text
                className={cn(
                  'flex-1 text-[15.5px]',
                  manifest ? 'text-primary font-medium' : 'text-foreground'
                )}
              >
                {checkingUpdates
                  ? 'Checking for updates…'
                  : manifest
                    ? `Update available (${manifest.versionName})`
                    : 'Check for updates'}
              </Text>
              <Icon as={ChevronRight} className="text-muted-foreground size-4.5" />
            </Pressable>
          </Card>

          <Button
            variant="outline"
            className="h-11 w-full rounded-full"
            onPress={() => setConfirmSignOutOpen(true)}
          >
            <Icon as={LogOut} className="text-foreground size-4.5" />
            <Text>Sign out</Text>
          </Button>

          <View className="items-center gap-1 pt-0.5">
            <Text className="text-muted-foreground text-xs">{versionLabel}</Text>
            <View className="flex-row items-center gap-2">
              <Pressable onPress={() => void openExternalUri('https://orch.live/terms')}>
                <Text className="text-muted-foreground text-xs underline">Terms</Text>
              </Pressable>
              <Text className="text-muted-foreground text-xs">·</Text>
              <Pressable onPress={() => void openExternalUri('https://orch.live/privacy')}>
                <Text className="text-muted-foreground text-xs underline">Privacy</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </ScrollView>

      <InlineConfirmDialog
        open={confirmSignOutOpen}
        onOpenChange={setConfirmSignOutOpen}
        portalHost="account-sheet"
        title="Sign out?"
        description="You will need to sign in again to access your workspaces and runs."
        confirmLabel="Sign out"
        destructive
        onConfirm={() => {
          navigation.goBack();
          void signOut();
        }}
      />
      <PortalHost name="account-sheet" />
    </View>
  );
}
