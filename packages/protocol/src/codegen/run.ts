import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildOpenApiDocument } from "../openapi.ts";
import { generateKotlinClient, generateKotlinProtocol } from "./kotlin.ts";

const checkOnly = process.argv.includes("--check");
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

const protocolOpenApiPath = path.join(repoRoot, "packages/protocol/openapi.json");
const kotlinProtocolDir = path.join(
  repoRoot,
  "apps/mobile/app/src/main/java/com/orch/app/protocol",
);

const outputs: Array<{ filePath: string; content: string }> = [
  {
    filePath: protocolOpenApiPath,
    content: JSON.stringify(buildOpenApiDocument(), null, 2) + "\n",
  },
  {
    filePath: path.join(kotlinProtocolDir, "OrchProtocol.kt"),
    content: generateKotlinProtocol(),
  },
  {
    filePath: path.join(kotlinProtocolDir, "OrchClient.kt"),
    content: generateKotlinClient(),
  },
];

if (checkOnly) {
  let drifted = false;
  for (const out of outputs) {
    let existing = "";
    try {
      existing = readFileSync(out.filePath, "utf8");
    } catch {
      existing = "";
    }
    if (existing !== out.content) {
      console.error(`Codegen drift detected: ${path.relative(repoRoot, out.filePath)}`);
      drifted = true;
    }
  }
  if (drifted) {
    console.error("Run `pnpm gen:api` to regenerate OpenAPI & Kotlin contracts.");
    process.exit(1);
  }
  console.log("Protocol OpenAPI & Kotlin contracts are up to date.");
} else {
  mkdirSync(path.dirname(protocolOpenApiPath), { recursive: true });
  mkdirSync(kotlinProtocolDir, { recursive: true });
  for (const out of outputs) {
    writeFileSync(out.filePath, out.content, "utf8");
  }
  console.log(
    "Generated OpenAPI JSON and Kotlin protocol/client:",
    path.relative(repoRoot, protocolOpenApiPath),
    path.relative(repoRoot, kotlinProtocolDir),
  );
}
