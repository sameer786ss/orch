import {
  withAndroidManifest,
  withAndroidStyles,
  withAppBuildGradle,
  withDangerousMod,
  withMainApplication,
  withStringsXml,
  type ConfigPlugin,
} from '@expo/config-plugins';
import fs from 'node:fs';
import path from 'node:path';

function copyDirRecursive(src: string, dest: string): void {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export const withOrchAndroid: ConfigPlugin = (config) => {
  config = withStringsXml(config, (cfg) => {
    const resources = cfg.modResults.resources;
    const strings = resources.string ?? [];
    const upsert = (name: string, value: string) => {
      const existing = strings.find((s) => s.$?.name === name);
      if (existing) {
        existing._ = value;
      } else {
        strings.push({ $: { name }, _: value });
      }
    };
    upsert('app_name', 'Orch');
    resources.string = strings;
    return cfg;
  });

  config = withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest.$ = manifest.$ ?? {};
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }
    const permissions = manifest['uses-permission'] ?? [];
    const requiredPerms = [
      'android.permission.INTERNET',
      'android.permission.ACCESS_NETWORK_STATE',
      'android.permission.RECORD_AUDIO',
      'android.permission.REQUEST_INSTALL_PACKAGES',
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.POST_PROMOTED_NOTIFICATIONS',
    ];
    for (const perm of requiredPerms) {
      if (!permissions.some((p) => p.$?.['android:name'] === perm)) {
        permissions.push({ $: { 'android:name': perm } });
      }
    }
    manifest['uses-permission'] = permissions;

    const app = manifest.application?.[0];
    if (app) {
      app.$['android:allowBackup'] = 'false';
      app.$['android:enableOnBackInvokedCallback'] = 'true';

      const metaData = app['meta-data'] ?? [];
      const upsertMeta = (name: string, attrs: Record<string, string>) => {
        const existing = metaData.find((m) => m.$?.['android:name'] === name);
        if (existing) {
          Object.assign(existing.$, attrs);
        } else {
          metaData.push({ $: { 'android:name': name, ...attrs } });
        }
      };
      upsertMeta('io.sentry.auto-init', { 'android:value': 'false' });
      upsertMeta('com.google.firebase.messaging.default_notification_icon', {
        'android:resource': '@drawable/ic_notification',
      });
      upsertMeta('com.google.firebase.messaging.default_notification_color', {
        'android:resource': '@color/orch_accent',
        'tools:replace': 'android:resource',
      });
      upsertMeta('com.google.firebase.messaging.default_notification_channel_id', {
        'android:value': 'orch_runs',
        'tools:replace': 'android:value',
      });
      app['meta-data'] = metaData;

      const activity = app.activity?.find((a) => a.$?.['android:name'] === '.MainActivity');
      if (activity) {
        activity.$['android:launchMode'] = 'singleTask';
        activity.$['android:windowSoftInputMode'] = 'adjustResize';
      }

      const receivers = app.receiver ?? [];
      const ensureReceiver = (name: string) => {
        if (!receivers.some((r) => r.$?.['android:name'] === name)) {
          receivers.push({
            $: {
              'android:name': name,
              'android:exported': 'false',
            },
          });
        }
      };
      ensureReceiver('com.orch.app.bridge.UpdateInstallReceiver');
      ensureReceiver('com.orch.app.bridge.NotificationActionReceiver');
      app.receiver = receivers;

      const services = app.service ?? [];
      const rnfbMessaging = 'io.invertase.firebase.messaging.ReactNativeFirebaseMessagingService';
      if (!services.some((s) => s.$?.['android:name'] === rnfbMessaging)) {
        services.push({
          $: {
            'android:name': rnfbMessaging,
            'tools:node': 'remove',
          },
        } as (typeof services)[number]);
      }
      if (!services.some((s) => s.$?.['android:name'] === 'com.orch.app.bridge.OrchFirebaseMessagingService')) {
        services.push({
          $: {
            'android:name': 'com.orch.app.bridge.OrchFirebaseMessagingService',
            'android:exported': 'false',
          },
          'intent-filter': [
            {
              $: { 'android:priority': '100' } as NonNullable<
                NonNullable<(typeof services)[number]['intent-filter']>[number]['$']
              >,
              action: [{ $: { 'android:name': 'com.google.firebase.MESSAGING_EVENT' } }],
            },
          ],
        });
      }
      app.service = services;
    }

    return cfg;
  });

  config = withMainApplication(config, (cfg) => {
    let contents = cfg.modResults.contents;
    if (!contents.includes('com.orch.app.bridge.OrchNativeBootstrap')) {
      contents = contents.replace(
        'override fun onCreate() {',
        `override fun onCreate() {\n    com.orch.app.bridge.OrchNativeBootstrap.init(\n      this,\n      BuildConfig.FIREBASE_API_KEY,\n      BuildConfig.FIREBASE_PROJECT_ID,\n      BuildConfig.FIREBASE_APP_ID,\n      BuildConfig.FIREBASE_MESSAGING_SENDER_ID\n    )`
      );
    }
    cfg.modResults.contents = contents;
    return cfg;
  });

  config = withAppBuildGradle(config, (cfg) => {
    let gradle = cfg.modResults.contents;

    if (!gradle.includes('FIREBASE_API_KEY')) {
      const buildConfigSnippet = `
        def sentryDsn = providers.environmentVariable("SENTRY_DSN").orNull?.trim() ?: ""
        buildConfigField "String", "SENTRY_DSN", "\\"\${sentryDsn.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"")}\\""
        def firebaseApiKey = providers.environmentVariable("FIREBASE_API_KEY").orNull?.trim() ?: ""
        def firebaseProjectId = providers.environmentVariable("FIREBASE_PROJECT_ID").orNull?.trim() ?: ""
        def firebaseAppId = providers.environmentVariable("FIREBASE_APP_ID").orNull?.trim() ?: ""
        def firebaseMessagingSenderId = providers.environmentVariable("FIREBASE_MESSAGING_SENDER_ID").orNull?.trim() ?: ""
        buildConfigField "String", "FIREBASE_API_KEY", "\\"\${firebaseApiKey.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"")}\\""
        buildConfigField "String", "FIREBASE_PROJECT_ID", "\\"\${firebaseProjectId.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"")}\\""
        buildConfigField "String", "FIREBASE_APP_ID", "\\"\${firebaseAppId.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"")}\\""
        buildConfigField "String", "FIREBASE_MESSAGING_SENDER_ID", "\\"\${firebaseMessagingSenderId.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"")}\\""
      `;

      gradle = gradle.replace(
        /defaultConfig\s*\{/,
        `defaultConfig {\n${buildConfigSnippet}`
      );
    }

    if (!gradle.includes('KEYSTORE_PATH')) {
      gradle = gradle.replace(
        /signingConfigs\s*\{/,
        `signingConfigs {\n        release {\n            def keystorePath = providers.environmentVariable("KEYSTORE_PATH").orNull\n            if (keystorePath) {\n                storeFile file(keystorePath)\n                storePassword providers.environmentVariable("STORE_PASSWORD").orNull\n                keyAlias providers.environmentVariable("KEY_ALIAS").orNull\n                keyPassword providers.environmentVariable("KEY_PASSWORD").orNull\n            }\n        }`
      );
      gradle = gradle.replace(
        /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig\s*=?\s*(?:signingConfigs\.getByName\("debug"\)|signingConfigs\.debug)/,
        `$1signingConfig signingConfigs.release`
      );
    }

    if (!gradle.includes('androidx.browser:browser')) {
      gradle = gradle.replace(
        /dependencies\s*\{/,
        `dependencies {\n    implementation("androidx.browser:browser:1.10.0")`
      );
    }

    cfg.modResults.contents = gradle;
    return cfg;
  });

  config = withDangerousMod(config, [
    'android',
    async (cfg) => {
      const projectRoot = cfg.modRequest.projectRoot;
      const androidMain = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main');
      const resDir = path.join(androidMain, 'res');

      // Copy symbols SVGs + index.json to Android assets/symbols
      copyDirRecursive(
        path.join(projectRoot, 'assets', 'symbols'),
        path.join(androidMain, 'assets', 'symbols')
      );

      // Copy bundled xterm assets for SandboxTerminal WebView
      copyDirRecursive(
        path.join(projectRoot, 'assets', 'terminal'),
        path.join(androidMain, 'assets', 'terminal')
      );

      // Copy notification drawables (skip mipmap-* which Expo generates from app.config.ts)
      const resNotifDir = path.join(projectRoot, 'assets', 'res-notif');
      if (fs.existsSync(resNotifDir)) {
        for (const entry of fs.readdirSync(resNotifDir, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name.startsWith('drawable')) {
            copyDirRecursive(
              path.join(resNotifDir, entry.name),
              path.join(resDir, entry.name)
            );
          }
        }
      }

      // Ensure colors.xml and values-night/colors.xml for notification tint & splash background
      const valuesDir = path.join(resDir, 'values');
      const nightDir = path.join(resDir, 'values-night');
      fs.mkdirSync(valuesDir, { recursive: true });
      fs.mkdirSync(nightDir, { recursive: true });

      const lightColorsPath = path.join(valuesDir, 'orch_colors.xml');
      fs.writeFileSync(
        lightColorsPath,
        `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="orch_background">#FBF9F7</color>\n    <color name="orch_accent">#FC461A</color>\n    <color name="orch_error">#D3264E</color>\n</resources>\n`
      );

      const nightColorsPath = path.join(nightDir, 'orch_colors.xml');
      fs.writeFileSync(
        nightColorsPath,
        `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="orch_background">#0E0D0C</color>\n    <color name="orch_error">#FF5C78</color>\n</resources>\n`
      );

      const drawableDir = path.join(resDir, 'drawable');
      fs.mkdirSync(drawableDir, { recursive: true });
      fs.writeFileSync(
        path.join(drawableDir, 'orch_splash.xml'),
        `<?xml version="1.0" encoding="utf-8"?>\n<layer-list xmlns:android="http://schemas.android.com/apk/res/android">\n    <item android:drawable="@color/orch_background" />\n    <item\n        android:width="108dp"\n        android:height="108dp"\n        android:drawable="@drawable/ic_orch_logo"\n        android:gravity="center" />\n</layer-list>\n`
      );

      return cfg;
    },
  ]);

  config = withAndroidStyles(config, (cfg) => {
    const styles = cfg.modResults.resources.style ?? [];
    const splashStyle = styles.find((s) => s.$?.name === 'Theme.App.SplashScreen');
    if (splashStyle) {
      const items = splashStyle.item ?? [];
      const upsertItem = (name: string, value: string) => {
        const existing = items.find((i) => i.$?.name === name);
        if (existing) {
          existing._ = value;
        } else {
          items.push({ $: { name }, _: value });
        }
      };
      upsertItem('android:windowBackground', '@drawable/orch_splash');
      upsertItem('android:windowSplashScreenBackground', '@color/orch_background');
      upsertItem('android:windowSplashScreenAnimatedIcon', '@drawable/ic_orch_logo');
      upsertItem('android:windowSplashScreenIconBackgroundColor', '@color/orch_background');
      splashStyle.item = items;
    }
    cfg.modResults.resources.style = styles;
    return cfg;
  });

  return config;
};

export default withOrchAndroid;
