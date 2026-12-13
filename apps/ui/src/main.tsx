import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import * as Sentry from "@sentry/react";
import App from "./App";
import { runtime } from "./lib/runtime";
import { initSentry } from "./lib/sentry";
import "./assets/codicon.css";
import "./assets/fonts.css";
import "./global.css";

initSentry();
runtime.initWindowChrome();

createRoot(document.getElementById("root")!, {
  onUncaughtError: Sentry.reactErrorHandler(),
  onCaughtError: Sentry.reactErrorHandler(),
  onRecoverableError: Sentry.reactErrorHandler(),
}).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
