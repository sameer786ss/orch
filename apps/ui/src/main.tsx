import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import * as Sentry from "@sentry/react";
import App from "./App";
import { initSentry } from "./lib/sentry";
import "./assets/fonts.css";
import "./assets/codicon.css";
import "./global.css";

initSentry();

{
  const root = document.documentElement;
  const desktop = window.orchDesktop;
  if (desktop?.isElectron) {
    root.dataset.electron = "true";
    root.dataset.platform = desktop.platform;
    desktop.onWindowState(({ maximized, fullscreen, focused }) => {
      if (maximized) root.dataset.maximized = "true";
      else delete root.dataset.maximized;
      if (fullscreen) root.dataset.fullscreen = "true";
      else delete root.dataset.fullscreen;
      if (focused) delete root.dataset.unfocused;
      else root.dataset.unfocused = "true";
    });
  }

  window.addEventListener("focus", () => delete root.dataset.unfocused, { passive: true });
  window.addEventListener("blur", () => {
    root.dataset.unfocused = "true";
  }, { passive: true });

  let resizeTimer: number | undefined;
  window.addEventListener(
    "resize",
    () => {
      if (!root.dataset.resizing) root.dataset.resizing = "true";
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        delete root.dataset.resizing;
      }, 140);
    },
    { passive: true },
  );
}

createRoot(document.getElementById("root")!, {
  onUncaughtError: Sentry.reactErrorHandler(),
  onCaughtError: Sentry.reactErrorHandler(),
  onRecoverableError: Sentry.reactErrorHandler(),
}).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
