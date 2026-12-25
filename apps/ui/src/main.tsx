import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import * as Sentry from "@sentry/react";
import { initOrchWasm } from "@orch/api-client/core";
import { queryClient } from "./lib/queryClient";
import { runtime } from "./lib/runtime";
import { initSentry } from "./lib/sentry";
import "./assets/fonts.css";
import "./global.css";

initSentry();
runtime.initWindowChrome();

async function bootstrap() {
  await initOrchWasm();
  const { default: App } = await import("./App");
  createRoot(document.getElementById("root")!, {
    onUncaughtError: Sentry.reactErrorHandler(),
    onCaughtError: Sentry.reactErrorHandler(),
    onRecoverableError: Sentry.reactErrorHandler(),
  }).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App />
      </QueryClientProvider>
    </StrictMode>,
  );
}

void bootstrap();
