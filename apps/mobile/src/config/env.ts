import Constants from "expo-constants";
import { DEFAULT_CLOUD_API_URL, DEFAULT_WEB_APP_URL } from "@orch/protocol";

interface ExtraConfig {
  cloudApiUrl?: string;
  webBaseUrl?: string;
  termsUrl?: string;
  privacyUrl?: string;
  sentryDsn?: string;
  versionName?: string;
  versionCode?: number;
}

const extra = (Constants.expoConfig?.extra ?? {}) as ExtraConfig;

export const ENV = {
  cloudApiUrl: (extra.cloudApiUrl || DEFAULT_CLOUD_API_URL).replace(/\/+$/, ""),
  webBaseUrl: (extra.webBaseUrl || DEFAULT_WEB_APP_URL).replace(/\/+$/, ""),
  termsUrl: extra.termsUrl || `${DEFAULT_WEB_APP_URL}/terms`,
  privacyUrl: extra.privacyUrl || `${DEFAULT_WEB_APP_URL}/privacy`,
  sentryDsn: extra.sentryDsn || "",
  versionName: extra.versionName || "1.1.0",
  versionCode: extra.versionCode || 1_001_000,
} as const;
