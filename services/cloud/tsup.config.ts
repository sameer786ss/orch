import { cpSync } from "node:fs";
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/main.ts"],
  format: ["esm"],
  target: "node24",
  platform: "node",
  outDir: "dist",
  clean: true,
  sourcemap: true,
  noExternal: ["@orch/core", "@orch/protocol"],
  onSuccess: async () => {
    cpSync("../../packages/core/drizzle/pg", "dist/drizzle/pg", {
      recursive: true,
    });
  },
});
