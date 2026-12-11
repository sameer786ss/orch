export const IS_WEB = __ORCH_IS_WEB__;

export const GCP_FUNCTIONS_URL = (import.meta.env.GCP_FUNCTIONS_URL ?? "")
  .trim()
  .replace(/\/+$/, "");

export const WEB_SIGNIN_BASE_URL = "https://orch.live";

export const SENTRY_DSN_UI = (import.meta.env.SENTRY_DSN_UI ?? "").trim();
