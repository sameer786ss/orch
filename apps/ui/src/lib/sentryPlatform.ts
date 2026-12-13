import type * as Sentry from "@sentry/react";

export function initPlatformSentry(
  options: Sentry.BrowserOptions,
  initReact: (opts: Sentry.BrowserOptions) => void,
): void {
  initReact(options);
}
