import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import * as Sentry from "@sentry/react";
import App from "./App";
import { native } from "./lib/native";
import { initSentry } from "./lib/sentry";
import "./assets/fonts.css";
import "./assets/codicon.css";
import "./global.css";

initSentry();

if (native.initApp()) {
  createRoot(document.getElementById("root")!, {
    onUncaughtError: Sentry.reactErrorHandler(),
    onCaughtError: Sentry.reactErrorHandler(),
    onRecoverableError: Sentry.reactErrorHandler(),
  }).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
