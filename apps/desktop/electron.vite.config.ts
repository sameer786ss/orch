import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnv } from "vite";
import {
  REACT_COMPILER_BABEL,
  RENDERER_BUILD_BASE,
  RENDERER_ENV_PREFIX,
  createRendererDefines,
  rendererManualChunks,
} from "../ui/vite.shared";

const desktopPkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version?: string };

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, resolve(__dirname, "../.."), [
    "SENTRY_DESKTOP_DSN",
    "SENTRY_DSN",
    "FIREBASE_API_KEY",
  ]);
  const readVar = (key: string) => (process.env[key] ?? env[key] ?? "").trim();
  const sentryDsn = readVar("SENTRY_DESKTOP_DSN") || readVar("SENTRY_DSN");

  return {
  main: {
    define: {
      "process.env.ORCH_APP_VERSION": JSON.stringify(desktopPkg.version ?? "0.0.0"),
      "process.env.SENTRY_DSN": JSON.stringify(sentryDsn),
      "process.env.FIREBASE_API_KEY": JSON.stringify(readVar("FIREBASE_API_KEY")),
    },
    build: {
      sourcemap: "hidden",
      externalizeDeps: {
        exclude: [
          "@orch/api-client",
          "@orch/exec",
          "@orch/harness",
          "@orch/http",
          "@orch/protocol",
          "@orch/storage",
        ],
      },
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/main/index.ts"),
          utility: resolve(__dirname, "src/utility/index.ts"),
        },
        output: {
          format: "es",
          entryFileNames: "[name].mjs",
        },
      },
    },
  },
  preload: {
    build: {
      sourcemap: "hidden",
      externalizeDeps: false,
      isolatedEntries: true,
      rollupOptions: {
        input: {
          index: resolve(__dirname, "src/preload/index.ts"),
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, "../ui"),
    envDir: resolve(__dirname, "../.."),
    base: "/",
    envPrefix: RENDERER_ENV_PREFIX,
    define: {
      ...createRendererDefines(false, desktopPkg.version ?? "0.0.0"),
      "import.meta.env.SENTRY_DSN": JSON.stringify(sentryDsn),
    },
    resolve: {
      alias: {
        [resolve(__dirname, "../ui/src/lib/sentryPlatform.ts")]: resolve(
          __dirname,
          "src/renderer/sentryPlatform.ts",
        ),
      },
    },
    plugins: [
      react({
        babel: REACT_COMPILER_BABEL,
      }),
    ],
    build: {
      ...RENDERER_BUILD_BASE,
      outDir: resolve(__dirname, "out/renderer"),
      emptyOutDir: true,
      rollupOptions: {
        input: resolve(__dirname, "../ui/index.html"),
        output: {
          manualChunks: rendererManualChunks,
        },
      },
    },
  },
  };
});
