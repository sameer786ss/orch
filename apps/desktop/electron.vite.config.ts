import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnv } from "vite";

const desktopPkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version?: string };

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, resolve(__dirname, "../.."), "SENTRY_DSN");
  const sentryDsn = (process.env.SENTRY_DSN ?? env.SENTRY_DSN ?? "").trim();

  return {
  main: {
    define: {
      "process.env.SENTRY_DSN": JSON.stringify(sentryDsn),
    },
    build: {
      sourcemap: "hidden",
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
    base: "/",
    envPrefix: ["VITE_", "SENTRY_DSN"],
    define: {
      __ORCH_IS_WEB__: JSON.stringify(false),
      __ORCH_APP_VERSION__: JSON.stringify(desktopPkg.version ?? "0.0.0"),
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
      sourcemap: "hidden",
      minify: "esbuild",
      cssMinify: "esbuild",
      modulePreload: {
        polyfill: false,
      },
      rollupOptions: {
        input: resolve(__dirname, "../ui/index.html"),
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, "/");
            if (!normalized.includes("/node_modules/")) return undefined;
            const nmIndex = normalized.lastIndexOf("/node_modules/");
            const segments = normalized.slice(nmIndex + "/node_modules/".length).split("/");
            const pkgName =
              segments[0]!.startsWith("@") && segments.length > 1
                ? `${segments[0]}/${segments[1]}`
                : segments[0]!;
            if (pkgName === "react" || pkgName === "react-dom" || pkgName.startsWith("@tanstack")) {
              return "vendor-react";
            }
            if (pkgName === "radix-ui" || pkgName.startsWith("@radix-ui")) return "vendor-radix";
            if (pkgName === "motion" || pkgName.startsWith("framer-motion")) return "vendor-motion";
            if (pkgName === "@paper-design/shaders-react" || pkgName === "@paper-design/shaders") return "vendor-shaders";
            if (pkgName.startsWith("@tiptap")) return "vendor-tiptap";
            if (pkgName.startsWith("@xterm")) return "vendor-xterm";
            if (pkgName === "@react-symbols/icons") return "vendor-icons";
            if (pkgName === "@shikijs/core" || pkgName === "@shikijs/engine-javascript") return "vendor-shiki";
            if (pkgName === "pdfjs-dist") return normalized.includes("worker") ? undefined : "vendor-pdf";
            if (pkgName === "docx-preview") return "vendor-docx";
            if (pkgName === "pptxviewjs" || pkgName === "chart.js" || pkgName === "jszip") return "vendor-pptx";
            if (pkgName === "exceljs") return "vendor-xlsx";
            if (pkgName === "streamdown" || pkgName.startsWith("@streamdown")) return "vendor-markdown";
            return undefined;
          },
        },
      },
    },
  },
  };
});
