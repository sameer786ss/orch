import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildOpenApiDocument } from "../openapi.ts";
import { generateKotlinConstants, generateKotlinEvents } from "./kotlin.ts";

const checkOnly = process.argv.includes("--check");
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

const targets: ReadonlyArray<{ file: string; content: string }> = [
  {
    file: path.join(repoRoot, "packages/protocol/openapi.json"),
    content: JSON.stringify(buildOpenApiDocument(), null, 2) + "\n",
  },
  {
    file: path.join(
      repoRoot,
      "apps/mobile/app/src/main/java/com/orch/app/protocol/OrchConstants.kt",
    ),
    content: generateKotlinConstants(),
  },
  {
    file: path.join(
      repoRoot,
      "apps/mobile/app/src/main/java/com/orch/app/protocol/OrchStreamEvents.kt",
    ),
    content: generateKotlinEvents(),
  },
];

if (checkOnly) {
  let failed = false;
  for (const t of targets) {
    let existing = "";
    try {
      existing = readFileSync(t.file, "utf8");
    } catch {
      existing = "";
    }
    if (existing !== t.content) {
      console.error(`Contract drift detected: ${path.relative(repoRoot, t.file)}`);
      failed = true;
    }
  }
  if (failed) {
    console.error("Run `pnpm gen:api` to regenerate OpenAPI & Kotlin contracts.");
    process.exit(1);
  }
  console.log("Protocol OpenAPI & Kotlin contracts are up to date.");
} else {
  for (const t of targets) {
    mkdirSync(path.dirname(t.file), { recursive: true });
    writeFileSync(t.file, t.content, "utf8");
    console.log("Generated:", path.relative(repoRoot, t.file));
  }
}
