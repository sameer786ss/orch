import { Image } from 'expo-image';
import React from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { NoticeBanner } from '@/components/NoticeBanner';
import { Button } from '@/components/ui/button';
import { Text } from '@/components/ui/text';
import { useAuthStore } from '@/data/authStore';
import { GoogleLogoIcon } from '@/icons/BrandSvgs';
import { openExternalUri } from '@/utils/formatting';

const ORCH_LOGO = require('../../assets/images/ic_orch_logo.png');

export function AuthScreen() {
  const insets = useSafeAreaInsets();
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
          <View className="bg-surface-high mb-1 size-17 items-center justify-center rounded-2xl">
            <Image
              source={ORCH_LOGO}
              style={{ width: 44, height: 44 }}
              contentFit="contain"
            />
          </View>
          <Text className="text-foreground text-4xl font-bold tracking-tight">
            Orch
          </Text>
          <Text className="text-muted-foreground text-[22px] leading-7.5 font-semibold">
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
            variant="inverse"
            size="lg"
            className="w-full rounded-full"
            disabled={signingIn}
            accessibilityLabel="Continue with Google"
            onPress={() => void signIn()}
          >
            {signingIn ? (
              <ActivityIndicator size={18} colorClassName="text-inverse-foreground" />
            ) : (
              <GoogleLogoIcon size={18} />
            )}
            <Text>{signingIn ? 'Signing in…' : 'Continue with Google'}</Text>
          </Button>

          <View className="flex-row flex-wrap justify-center">
            <Text className="text-muted-foreground text-xs">
              By continuing you agree to our{' '}
            </Text>
            <Pressable onPress={() => void openExternalUri('https://orch.live/terms')}>
              <Text className="text-foreground text-xs underline">Terms</Text>
            </Pressable>
            <Text className="text-muted-foreground text-xs"> and </Text>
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
