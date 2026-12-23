import { init as initElectronRenderer } from "@sentry/electron/renderer";

export function initPlatformSentry<T extends object>(
  options: T,
  initReact: (opts: T) => void,
): void {
  initElectronRenderer(
    options as unknown as Parameters<typeof initElectronRenderer>[0],
    (merged) => initReact(merged as T),
  );
}
