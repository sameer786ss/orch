import type { ExpoConfig, ConfigContext } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const versionName = process.env.VERSION_NAME?.trim() || '1.1.0';
  const versionCodeRaw = Number.parseInt(process.env.VERSION_CODE?.trim() || '', 10);
  const versionCode = Number.isFinite(versionCodeRaw) && versionCodeRaw > 0 ? versionCodeRaw : 1001000;

  return {
    ...config,
    name: 'Orch',
    slug: 'orch',
    scheme: 'orch',
    version: versionName,
    orientation: 'default',
    userInterfaceStyle: 'automatic',
    icon: './assets/images/ic_orch_logo.png',
    android: {
      package: 'com.orch.app',
      versionCode,
      predictiveBackGestureEnabled: true,
      adaptiveIcon: {
        foregroundImage: './assets/images/ic_orch_logo.png',
        backgroundColor: '#0E0D0C',
      },
    },
    plugins: [
      [
        'expo-build-properties',
        {
          android: {
            compileSdkVersion: 37,
            targetSdkVersion: 36,
            minSdkVersion: 31,
            kotlinVersion: '2.4.0',
            buildArchs: ['arm64-v8a'],
            enableMinifyInReleaseBuilds: true,
            enableShrinkResourcesInReleaseBuilds: true,
          },
        },
      ],
      [
        'expo-font',
        {
          fonts: [
            './assets/fonts/hubot_sans.ttf',
            './assets/fonts/mona_sans.ttf',
            './assets/fonts/monaspace_neon_regular.otf',
            './assets/fonts/material_symbols_rounded.ttf',
          ],
        },
      ],
      [
        'expo-splash-screen',
        {
          backgroundColor: '#FBF9F7',
          image: './assets/images/ic_orch_logo.png',
          imageWidth: 108,
          dark: {
            backgroundColor: '#0E0D0C',
            image: './assets/images/ic_orch_logo.png',
          },
        },
      ],
      'expo-system-ui',
      './plugins/withOrchAndroid',
    ],
    extra: {
      versionName,
      versionCode,
      sentryDsn: process.env.SENTRY_DSN?.trim() || '',
    },
  };
};
