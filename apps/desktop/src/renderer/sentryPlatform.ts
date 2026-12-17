import { init as initElectronRenderer } from "@sentry/electron/renderer";
import type * as Sentry from "@sentry/react";

export function initPlatformSentry(
  options: Sentry.BrowserOptions,
  initReact: (opts: Sentry.BrowserOptions) => void,
): void {
  initElectronRenderer(
    options as unknown as Parameters<typeof initElectronRenderer>[0],
    (merged) => initReact(merged as Sentry.BrowserOptions),
  );
}
