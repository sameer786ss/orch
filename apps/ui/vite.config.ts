import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import react from "@vitejs/plugin-react";
import {
  REACT_COMPILER_BABEL,
  RENDERER_BUILD_BASE,
  RENDERER_ENV_PREFIX,
  createRendererDefines,
  rendererManualChunks,
} from "./vite.shared";

const uiPkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version?: string };

export default defineConfig(({ command, mode }) => {
  const isWeb = mode === "web" || process.env.VITE_TARGET === "web";
  const version = uiPkg.version ?? "0.0.0";

  return {
    envDir: resolve(__dirname, "../.."),
    plugins: [
      react({
        babel: REACT_COMPILER_BABEL,
      }),
      ...(isWeb && command === "build"
        ? [
            sentryVitePlugin({
              release: { name: `orch-web@${version}` },
              sourcemaps: { delete: true },
              telemetry: false,
            }),
          ]
        : []),
    ],
    envPrefix: RENDERER_ENV_PREFIX,
    define: createRendererDefines(isWeb, version),
    build: {
      ...RENDERER_BUILD_BASE,
      rollupOptions: {
        output: {
          manualChunks: rendererManualChunks,
        },
      },
    },
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
    },
  };
});
