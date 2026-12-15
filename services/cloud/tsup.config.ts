import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "tsup";

const req = createRequire(import.meta.url);
let sdNotifyDir: string | null = null;
try {
  sdNotifyDir = dirname(req.resolve("sd-notify/package.json"));
} catch {
  sdNotifyDir = null;
}

export default defineConfig({
  entry: {
    main: "src/main.ts",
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
  external: ["kerberos", "sd-notify"],
  noExternal: [/^(?!(kerberos|sd-notify)$).+/],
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
    if (sdNotifyDir) {
      const dest = join("dist", "node_modules", "sd-notify");
      mkdirSync(dest, { recursive: true });
      cpSync(sdNotifyDir, dest, { recursive: true, dereference: true });
    }
    writeFileSync("dist/package.json", JSON.stringify({ type: "module" }) + "\n");
  },
});
