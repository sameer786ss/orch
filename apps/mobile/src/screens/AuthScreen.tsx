import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import { Button, Text } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchNotice } from '../components/Feedback';
import { OrchCenteredLoader } from '../components/Progress';
import { useAuthStore } from '../data/authStore';
import { GoogleLogoIcon } from '../icons/BrandSvgs';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { openExternalUri } from '../utils/formatting';

const ORCH_LOGO = require('../../assets/images/ic_orch_logo.png');

export function AuthScreen() {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const { loading, signingIn, error, signIn, clearError } = useAuthStore();

  if (loading) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <OrchCenteredLoader />
      </View>
    );
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.background,
          paddingTop: insets.top + 24,
          paddingBottom: Math.max(24, insets.bottom + 16),
        },
      ]}
    >
      <View style={styles.contentWrap}>
        <View style={styles.heroBlock}>
          <View
            style={[
              styles.logoBadge,
              { backgroundColor: colors.surfaceContainerHigh },
            ]}
          >
            <Image source={ORCH_LOGO} style={styles.logoImage} contentFit="contain" />
          </View>
          <Text style={[OrchTextStyles.displayMedium, { color: colors.onBackground }]}>
            Orch
          </Text>
          <Text
            style={[
              OrchTextStyles.headlineSmall,
              styles.tagline,
              { color: colors.onSurfaceVariant },
            ]}
          >
            Build, run, and ship software from anywhere.
          </Text>
        </View>

        <View style={styles.footerBlock}>
          {error ? (
            <OrchNotice
              message={error}
              tone="error"
              actionLabel="Dismiss"
              onAction={clearError}
            />
          ) : null}

          <Button
            mode="filled"
            size="large"
            shape="round"
            loading={signingIn}
            disabled={signingIn}
            buttonColor={colors.primary}
            textColor={colors.onPrimary}
            onPress={() => void signIn()}
            icon={() => <GoogleLogoIcon size={18} />}
            contentStyle={styles.signInContent}
            style={styles.signInBtn}
          >
            {signingIn ? 'Signing in…' : 'Continue with Google'}
          </Button>

          <View style={styles.legalRow}>
            <Text style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}>
              By continuing you agree to our{' '}
            </Text>
            <Pressable onPress={() => void openExternalUri('https://orch.live/terms')}>
              <Text
                style={[
                  OrchTextStyles.bodySmall,
                  styles.legalLink,
                  { color: colors.onSurface },
                ]}
              >
                Terms
              </Text>
            </Pressable>
            <Text style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}>
              {' '}and{' '}
            </Text>
            <Pressable onPress={() => void openExternalUri('https://orch.live/privacy')}>
              <Text
                style={[
                  OrchTextStyles.bodySmall,
                  styles.legalLink,
                  { color: colors.onSurface },
                ]}
              >
                Privacy Policy
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: OrchDimens.PageGutter,
  },
  contentWrap: {
    flex: 1,
    width: '100%',
    maxWidth: 460,
    justifyContent: 'space-between',
    paddingVertical: 16,
  },
  heroBlock: {
    flex: 1,
    justifyContent: 'center',
    gap: 14,
  },
  logoBadge: {
    width: 68,
    height: 68,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  logoImage: {
    width: 44,
    height: 44,
  },
  tagline: {
    lineHeight: 30,
  },
  footerBlock: {
    gap: 14,
  },
  signInBtn: {
    width: '100%',
  },
  signInContent: {
    height: 54,
  },
  legalRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
  legalLink: {
    textDecorationLine: 'underline',
  },
});
