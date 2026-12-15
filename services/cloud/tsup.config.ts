import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { defineConfig } from "tsup";

const req = createRequire(import.meta.url);
let sdNotifyPkgPath: string | null = null;
try {
  sdNotifyPkgPath = req.resolve("sd-notify/package.json");
} catch {
  sdNotifyPkgPath = null;
}

function resolvePackageJson(resolver: NodeRequire, pkgName: string): string {
  try {
    return resolver.resolve(`${pkgName}/package.json`);
  } catch {
    let dir = dirname(resolver.resolve(pkgName));
    while (true) {
      const candidate = join(dir, "package.json");
      if (existsSync(candidate)) {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { name?: string };
        if (parsed.name === pkgName) return candidate;
      }
      const parent = dirname(dir);
      if (parent === dir) {
        throw new Error(`Unable to locate package.json for "${pkgName}"`);
      }
      dir = parent;
    }
  }
}

function copyPackageTree(
  pkgName: string,
  fromFile: string,
  optional: boolean,
  copiedTopLevel = new Map<string, string>(),
): void {
  const resolver = createRequire(fromFile);
  let pkgJsonPath: string;
  try {
    pkgJsonPath = resolvePackageJson(resolver, pkgName);
  } catch (err) {
    if (optional) return;
    throw new Error(`Failed to resolve required dependency "${pkgName}" from ${fromFile}`, {
      cause: err,
    });
  }

  const pkgDir = dirname(pkgJsonPath);
  const existing = copiedTopLevel.get(pkgName);
  if (existing === pkgDir) return;

  let dest: string;
  if (existing && existing !== pkgDir) {
    const parentPkg = JSON.parse(readFileSync(fromFile, "utf8")) as { name: string };
    dest = join("dist", "node_modules", parentPkg.name, "node_modules", pkgName);
  } else {
    copiedTopLevel.set(pkgName, pkgDir);
    dest = join("dist", "node_modules", pkgName);
  }

  mkdirSync(dest, { recursive: true });
  cpSync(pkgDir, dest, { recursive: true, dereference: true });

  const pkg = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
  };

  for (const dep of Object.keys(pkg.dependencies ?? {})) {
    copyPackageTree(dep, pkgJsonPath, false, copiedTopLevel);
  }
  for (const dep of Object.keys(pkg.optionalDependencies ?? {})) {
    copyPackageTree(dep, pkgJsonPath, true, copiedTopLevel);
  }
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
    if (sdNotifyPkgPath) {
      copyPackageTree("sd-notify", import.meta.url, false);
    }
    writeFileSync("dist/package.json", JSON.stringify({ type: "module" }) + "\n");
  },
});
