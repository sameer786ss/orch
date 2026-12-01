export const IS_WEB = import.meta.env.MODE === "web" || import.meta.env.VITE_TARGET === "web";

export const WEB_API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL ||
  import.meta.env.VITE_GCP_FUNCTIONS_URL ||
  "https://orchapi.duckdns.org"
).replace(/\/+$/, "");

export const WEB_SENTRY_DSN = (import.meta.env.VITE_SENTRY_DSN || "").trim();

export function getFirebaseWebConfig() {
  const projectId = (import.meta.env.VITE_FIREBASE_PROJECT_ID || "").trim();
  const explicitAuthDomain = (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "").trim();
  return {
    apiKey: (import.meta.env.VITE_FIREBASE_API_KEY || "").trim(),
    authDomain: explicitAuthDomain || (projectId ? `${projectId}.firebaseapp.com` : ""),
    projectId,
    appId: (import.meta.env.VITE_FIREBASE_APP_ID || "").trim(),
  };
}
