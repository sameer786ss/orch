/// <reference types="vite/client" />
declare const __ORCH_IS_WEB__: boolean;

interface ImportMetaEnv {
  readonly GCP_FUNCTIONS_URL?: string;
  readonly FIREBASE_API_KEY?: string;
  readonly SENTRY_DSN?: string;
  readonly VITE_TARGET?: string;
}
