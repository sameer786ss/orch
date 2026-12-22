import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildOpenApiDocument } from "../openapi.ts";

const checkOnly = process.argv.includes("--check");
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const openapiFile = path.join(repoRoot, "packages/protocol/openapi.json");
const content = JSON.stringify(buildOpenApiDocument(), null, 2) + "\n";

if (checkOnly) {
  let existing = "";
  try {
    existing = readFileSync(openapiFile, "utf8");
  } catch {
    existing = "";
  }
  if (existing !== content) {
    console.error(`Contract drift detected: ${path.relative(repoRoot, openapiFile)}`);
    console.error("Run `pnpm gen:api` to regenerate OpenAPI & API client contracts.");
    process.exit(1);
  }
  console.log("Protocol OpenAPI contract is up to date.");
} else {
  mkdirSync(path.dirname(openapiFile), { recursive: true });
  writeFileSync(openapiFile, content, "utf8");
  console.log("Generated:", path.relative(repoRoot, openapiFile));
}
