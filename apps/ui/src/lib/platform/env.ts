export const IS_WEB = import.meta.env.MODE === "web" || import.meta.env.VITE_TARGET === "web";

export const WEB_API_BASE_URL = (import.meta.env.VITE_GCP_FUNCTIONS_URL || "")
  .trim()
  .replace(/\/+$/, "");

export const WEB_SIGNIN_BASE_URL = "https://orch.live";

export const FIREBASE_API_KEY = (import.meta.env.VITE_FIREBASE_API_KEY || "").trim();

export const WEB_SENTRY_DSN = (import.meta.env.VITE_SENTRY_DSN || "").trim();
