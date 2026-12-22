import fs from "node:fs";
import path from "node:path";
import type { ConfigContext, ExpoConfig } from "expo/config";

function resolveGoogleServicesFile(): string | undefined {
  const staticFile = path.join(__dirname, "google-services.json");
  if (fs.existsSync(staticFile)) {
    return "./google-services.json";
  }

  const rawJson = process.env.GOOGLE_SERVICES_JSON?.trim();
  const generatedDir = path.join(__dirname, ".generated");
  const generatedPath = path.join(generatedDir, "google-services.json");

  if (rawJson) {
    fs.mkdirSync(generatedDir, { recursive: true });
    fs.writeFileSync(generatedPath, rawJson, "utf8");
    return "./.generated/google-services.json";
  }

  const apiKey = process.env.FIREBASE_API_KEY?.trim();
  const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
  const appId = process.env.FIREBASE_APP_ID?.trim();
  const senderId = process.env.FIREBASE_MESSAGING_SENDER_ID?.trim();

  if (apiKey && projectId && appId && senderId) {
    const synthesized = {
      project_info: {
        project_number: senderId,
        project_id: projectId,
        storage_bucket: `${projectId}.firebasestorage.app`,
      },
      client: [
        {
          client_info: {
            mobilesdk_app_id: appId,
            android_client_info: {
              package_name: "com.orch.app",
            },
          },
          api_key: [{ current_key: apiKey }],
        },
      ],
      configuration_version: "1",
    };
    fs.mkdirSync(generatedDir, { recursive: true });
    fs.writeFileSync(generatedPath, JSON.stringify(synthesized, null, 2), "utf8");
    return "./.generated/google-services.json";
  }

  return undefined;
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const googleServicesFile = resolveGoogleServicesFile();
  const versionCode = Number.parseInt(process.env.VERSION_CODE ?? "", 10) || 1_001_000;
  const versionName = process.env.VERSION_NAME?.trim() || "1.1.0";
  const cloudApiUrl = process.env.CLOUD_API_URL?.trim() || "https://api.orch.live";
  const webBaseUrl = process.env.ORCH_WEB_BASE_URL?.trim() || "https://orch.live";
  const sentryDsn = process.env.SENTRY_DSN?.trim() || "";
  const sentryOrg = process.env.SENTRY_ORG?.trim() || "";
  const sentryProject = process.env.SENTRY_PROJECT?.trim() || "";

  const plugins: NonNullable<ExpoConfig["plugins"]> = [
    [
      "expo-font",
      {
        fonts: [
          "./assets/fonts/mona_sans.ttf",
          "./assets/fonts/hubot_sans.ttf",
          "./assets/fonts/codicon.ttf",
        ],
      },
    ],
    "expo-web-browser",
    "expo-sqlite",
    [
      "expo-image-picker",
      {
        photosPermission: "Allow Orch to attach photos from your library.",
      },
    ],
    "expo-document-picker",
    "expo-video",
    [
      "expo-audio",
      {
        microphonePermission: false,
      },
    ],
    [
      "@siteed/audio-studio",
      {
        enablePhoneStateHandling: false,
        enableNotifications: false,
      },
    ],
    "@config-plugins/react-native-blob-util",
    "@config-plugins/react-native-pdf",
    "@notifee/react-native",
    "./plugins/withOrchAndroid",
  ];

  if (googleServicesFile) {
    plugins.unshift("@react-native-firebase/app");
  }

  if (sentryOrg && sentryProject) {
    plugins.push([
      "@sentry/react-native/expo",
      {
        organization: sentryOrg,
        project: sentryProject,
      },
    ]);
  }

  const webHost = new URL(webBaseUrl).host || "orch.live";

  return {
    ...config,
    name: "Orch",
    slug: "orch",
    version: versionName,
    scheme: "orch",
    platforms: ["android"],
    orientation: "default",
    userInterfaceStyle: "dark",
    backgroundColor: "#0A0A0A",
    icon: "./assets/images/icon.png",
    splash: {
      image: "./assets/images/orch-logo.png",
      resizeMode: "contain",
      backgroundColor: "#0A0A0A",
    },
    updates: {
      fallbackToCacheTimeout: 0,
    },
    runtimeVersion: {
      policy: "appVersion",
    },
    android: {
      package: "com.orch.app",
      versionCode,
      adaptiveIcon: {
        foregroundImage: "./assets/images/adaptive-icon.png",
        backgroundColor: "#0A0A0A",
      },
      ...(googleServicesFile ? { googleServicesFile } : {}),
      permissions: [
        "android.permission.INTERNET",
        "android.permission.ACCESS_NETWORK_STATE",
        "android.permission.RECORD_AUDIO",
        "android.permission.POST_NOTIFICATIONS",
      ],
      intentFilters: [
        {
          action: "VIEW",
          autoVerify: true,
          data: [
            { scheme: "https", host: webHost, pathPrefix: "/auth/android-callback" },
            { scheme: "https", host: webHost, pathPrefix: "/oauth/composio" },
          ],
          category: ["BROWSABLE", "DEFAULT"],
        },
        {
          action: "VIEW",
          data: [{ scheme: "orch" }],
          category: ["BROWSABLE", "DEFAULT"],
        },
      ],
    },
    notification: {
      icon: "./assets/images/notification-icon.png",
      color: "#FC461A",
    },
    plugins,
    extra: {
      cloudApiUrl,
      webBaseUrl,
      termsUrl: `${webBaseUrl.replace(/\/+$/, "")}/terms`,
      privacyUrl: `${webBaseUrl.replace(/\/+$/, "")}/privacy`,
      sentryDsn,
      versionName,
      versionCode,
    },
  };
};
