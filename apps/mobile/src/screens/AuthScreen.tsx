import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchNotice } from '../components/Feedback';
import { useAuthStore } from '../data/authStore';
import { GoogleLogoIcon } from '../icons/BrandSvgs';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { openExternalUri } from '../utils/formatting';

const ORCH_LOGO = require('../../assets/images/ic_orch_logo.png');

export function AuthScreen() {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const { signingIn, error, signIn, clearError } = useAuthStore();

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

          <View
            style={[
              styles.signInBtnWrap,
              { backgroundColor: colors.inverseSurface },
              signingIn && styles.disabled,
            ]}
          >
            <Pressable
              onPress={() => void signIn()}
              disabled={signingIn}
              android_ripple={{ color: `${colors.inverseOnSurface}24`, foreground: true }}
              accessibilityRole="button"
              accessibilityLabel="Continue with Google"
              accessibilityState={{ disabled: signingIn, busy: signingIn }}
              style={({ pressed }) => [
                styles.signInBtn,
                pressed && styles.pressed,
              ]}
            >
              {signingIn ? (
                <ActivityIndicator size={18} color={colors.inverseOnSurface} />
              ) : (
                <GoogleLogoIcon size={18} />
              )}
              <Text
                style={[
                  OrchTextStyles.labelLarge,
                  { color: colors.inverseOnSurface },
                ]}
              >
                {signingIn ? 'Signing in…' : 'Continue with Google'}
              </Text>
            </Pressable>
          </View>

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
  signInBtnWrap: {
    width: '100%',
    borderRadius: OrchShapes.extraExtraLarge,
    overflow: 'hidden',
  },
  signInBtn: {
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingHorizontal: 20,
  },
  disabled: {
    opacity: 0.65,
  },
  pressed: {
    opacity: 0.85,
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
