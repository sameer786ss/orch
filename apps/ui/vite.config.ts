import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const uiPkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version?: string };

export default defineConfig(({ mode }) => {
  const isWeb = mode === "web" || process.env.VITE_TARGET === "web";

  return {
    plugins: [
      react({
        babel: {
          plugins: [["babel-plugin-react-compiler", { target: "19" }]],
        },
      }),
    ],
    envPrefix: ["VITE_", "SENTRY_DSN"],
    define: {
      __ORCH_IS_WEB__: JSON.stringify(isWeb),
      __ORCH_APP_VERSION__: JSON.stringify(uiPkg.version ?? "0.0.0"),
    },
    build: {
      target: "esnext",
      sourcemap: "hidden",
      minify: "esbuild",
      cssMinify: "esbuild",
      modulePreload: {
        polyfill: false,
      },
      rollupOptions: {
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
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
    },
  };
});
