import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildOpenApiDocument } from "../openapi.ts";

const checkOnly = process.argv.includes("--check");
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const protocolOpenApiPath = path.join(repoRoot, "packages/protocol/openapi.json");
const content = JSON.stringify(buildOpenApiDocument(), null, 2) + "\n";

if (checkOnly) {
  let existing = "";
  try {
    existing = readFileSync(protocolOpenApiPath, "utf8");
  } catch {
    existing = "";
  }
  if (existing !== content) {
    console.error(
      `OpenAPI drift detected: ${path.relative(repoRoot, protocolOpenApiPath)}`,
    );
    console.error("Run `pnpm gen:api` to regenerate OpenAPI contracts.");
    process.exit(1);
  }
  console.log("Protocol OpenAPI contract is up to date.");
} else {
  mkdirSync(path.dirname(protocolOpenApiPath), { recursive: true });
  writeFileSync(protocolOpenApiPath, content, "utf8");
  console.log(
    "Generated OpenAPI JSON:",
    path.relative(repoRoot, protocolOpenApiPath),
  );
}
