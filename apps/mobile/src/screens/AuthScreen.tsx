import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Spinner, useThemeColor } from 'heroui-native';
import { Image } from '@/components/Image';
import { NoticeBanner } from '@/components/NoticeBanner';
import { useAuthStore } from '@/data/authStore';
import { GoogleLogoIcon } from '@/icons/BrandSvgs';
import { useAppTheme } from '@/lib/theme';
import { openExternalUri } from '@/utils/formatting';

const ORCH_LOGO = require('../../assets/images/ic_orch_logo.png');

export function AuthScreen() {
  const insets = useSafeAreaInsets();
  const { isDark } = useAppTheme();
  const bgColor = useThemeColor('background');
  const { signingIn, error, signIn, clearError } = useAuthStore();

  return (
    <View
      className="bg-background flex-1 items-center justify-center px-5"
      style={{
        paddingTop: insets.top + 24,
        paddingBottom: Math.max(24, insets.bottom + 16),
      }}
    >
      <View className="w-full max-w-[460px] flex-1 justify-between py-4">
        <View className="flex-1 justify-center gap-3.5">
          <View className="bg-surface-secondary mb-1 size-17 items-center justify-center rounded-2xl">
            <Image
              source={ORCH_LOGO}
              className="size-11"
              contentFit="contain"
            />
          </View>
          <Text className="text-foreground text-4xl font-bold tracking-tight">
            Orch
          </Text>
          <Text className="text-muted text-[22px] leading-7.5 font-semibold">
            Build, run, and ship software from anywhere.
          </Text>
        </View>

        <View className="gap-3.5">
          {error ? (
            <NoticeBanner
              message={error}
              tone="error"
              actionLabel="Dismiss"
              onAction={clearError}
            />
          ) : null}

          <Button
            size="lg"
            className="bg-inverse w-full rounded-2xl"
            isDisabled={signingIn}
            accessibilityLabel="Continue with Google"
            onPress={() => void signIn()}
          >
            {signingIn ? (
              <Spinner size="sm" color={isDark ? bgColor : '#FBF9F7'} />
            ) : (
              <GoogleLogoIcon size={18} />
            )}
            <Button.Label className="text-inverse-foreground font-semibold">
              {signingIn ? 'Signing in…' : 'Continue with Google'}
            </Button.Label>
          </Button>

          <View className="flex-row flex-wrap justify-center">
            <Text className="text-muted text-xs">
              By continuing you agree to our{' '}
            </Text>
            <Pressable onPress={() => void openExternalUri('https://orch.live/terms')}>
              <Text className="text-foreground text-xs underline">Terms</Text>
            </Pressable>
            <Text className="text-muted text-xs"> and </Text>
            <Pressable onPress={() => void openExternalUri('https://orch.live/privacy')}>
              <Text className="text-foreground text-xs underline">
                Privacy Policy
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}
