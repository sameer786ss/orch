import { DEFAULT_CLOUD_API_URL, DEFAULT_WEB_APP_URL } from "@orch/protocol";

export const IS_WEB = __ORCH_IS_WEB__;

export const CLOUD_API_URL = (
  import.meta.env.VITE_CLOUD_API_URL ?? DEFAULT_CLOUD_API_URL
)
  .trim()
  .replace(/\/+$/, "");

export const WEB_SIGNIN_BASE_URL = (
  import.meta.env.VITE_WEB_APP_URL ?? DEFAULT_WEB_APP_URL
)
  .trim()
  .replace(/\/+$/, "");

export const SENTRY_DSN_UI = (import.meta.env.SENTRY_DSN_UI ?? "").trim();
