import { cpSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";

const piEntryPath = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const piDistDir = dirname(piEntryPath);
const piReq = createRequire(piEntryPath);
const imageResizeWorkerEntry = join(piDistDir, "utils/image-resize-worker.js");
const photonWasmPath = join(
  dirname(piReq.resolve("@silvia-odwyer/photon-node")),
  "photon_rs_bg.wasm",
);

export default defineConfig({
  entry: {
    main: "src/main.ts",
    "image-resize-worker": imageResizeWorkerEntry,
  },
  format: ["esm"],
  target: "node24",
  platform: "node",
  outDir: "dist",
  clean: true,
  minify: true,
  treeshake: true,
  splitting: false,
  shims: true,
  sourcemap: "hidden",
  external: ["kerberos"],
  noExternal: [/^(?!kerberos$).+/],
  banner: {
    js: 'import { createRequire as __orchCreateRequire } from "node:module"; const require = __orchCreateRequire(import.meta.url);',
  },
  esbuildOptions(options) {
    options.legalComments = "none";
    options.drop = ["debugger"];
    options.define = {
      ...options.define,
      "process.env.NODE_ENV": '"production"',
    };
  },
  onSuccess: async () => {
    cpSync("../../packages/core/drizzle/pg", "dist/drizzle/pg", {
      recursive: true,
    });
    cpSync(photonWasmPath, "dist/photon_rs_bg.wasm");
    writeFileSync("dist/package.json", JSON.stringify({ type: "module" }) + "\n");
  },
});
