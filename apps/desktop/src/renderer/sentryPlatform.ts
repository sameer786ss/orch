import { init as initElectronRenderer } from "@sentry/electron/renderer";

export function initPlatformSentry<TOptions extends object>(
  options: TOptions,
  initReact: (opts: TOptions) => void,
): void {
  initElectronRenderer(
    options as Parameters<typeof initElectronRenderer>[0],
    (merged) => {
      initReact(merged as TOptions);
    },
  );
}
