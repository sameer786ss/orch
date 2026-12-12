import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { resolve } from "node:path";

export default defineConfig({
  main: {
    build: {
      externalizeDeps: {
        exclude: ["@orch/api-client", "@orch/core", "@orch/protocol"],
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
    envPrefix: ["VITE_", "SENTRY_DSN_UI"],
    define: {
      __ORCH_IS_WEB__: JSON.stringify(false),
    },
    plugins: [
      react({
        babel: {
          plugins: [["babel-plugin-react-compiler", { target: "19" }]],
        },
      }),
    ],
    build: {
      outDir: resolve(__dirname, "out/renderer"),
      emptyOutDir: true,
      target: "esnext",
      sourcemap: false,
      rollupOptions: {
        input: resolve(__dirname, "../ui/index.html"),
      },
    },
  },
});
