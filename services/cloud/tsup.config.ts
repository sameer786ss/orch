import { cpSync, writeFileSync } from "node:fs";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts"],
  format: ["esm"],
  target: "node24",
  platform: "node",
  outDir: "dist",
  clean: true,
  minify: true,
  treeshake: true,
  splitting: false,
  sourcemap: "hidden",
  noExternal: [/.*/],
  banner: {
    js: 'import { createRequire as __orchCreateRequire } from "node:module"; const require = __orchCreateRequire(import.meta.url);',
  },
  esbuildOptions(options) {
    options.legalComments = "none";
    options.drop = ["debugger"];
    options.external = ["kerberos"];
    options.define = {
      ...options.define,
      "process.env.NODE_ENV": '"production"',
    };
  },
  onSuccess: async () => {
    cpSync("../../packages/core/drizzle/pg", "dist/drizzle/pg", {
      recursive: true,
    });
    writeFileSync("dist/package.json", JSON.stringify({ type: "module" }) + "\n");
  },
});
