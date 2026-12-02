export const IS_WEB =
  typeof __ORCH_IS_WEB__ !== "undefined"
    ? __ORCH_IS_WEB__
    : import.meta.env.MODE === "web" || import.meta.env.VITE_TARGET === "web";

export const GCP_FUNCTIONS_URL = (import.meta.env.GCP_FUNCTIONS_URL || "")
  .trim()
  .replace(/\/+$/, "");

export const WEB_SIGNIN_BASE_URL = "https://orch.live";

export const FIREBASE_API_KEY = (import.meta.env.FIREBASE_API_KEY || "").trim();

export const SENTRY_DSN = (import.meta.env.SENTRY_DSN || "").trim();
