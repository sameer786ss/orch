import type {
  DirEntryDto,
  FileContentResponseDto,
  FileSearchMatchDto,
} from "@orch/protocol";
import {
  MAX_DIR_ENTRIES,
  MAX_SEARCH_RESULTS,
  MAX_TEXT_FILE_BYTES,
  SKIP_DIRS,
  classifyViewerKind,
} from "@orch/protocol";
import { rgPath as bundledRgPath } from "@vscode/ripgrep";
import fg from "fast-glob";
import ignore from "ignore";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { OrchError } from "../errors.ts";
import {
  detectMimeType,
  isBinaryBuffer,
  isTextMimeType,
  parseRipgrepJson,
  sortDirEntries,
} from "./shared.ts";

const execFileAsync = promisify(execFile);

function resolvedRipgrepPath(): string {
  return bundledRgPath.replace(/\bapp\.asar([/\\])/, "app.asar.unpacked$1");
}

function normalizeRel(p: string): string {
  return p.split(path.sep).join("/").replace(/^\.\//, "");
}

export function resolveLocalWorkspacePath(
  rootDir: string,
  relPath = ".",
): { rootReal: string; fullPath: string; relPath: string } {
  const rootReal = path.resolve(rootDir);
  const cleaned = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const fullPath = path.resolve(rootReal, cleaned || ".");
  if (fullPath !== rootReal && !fullPath.startsWith(rootReal + path.sep)) {
    throw OrchError.badRequest(`Path escapes workspace root: ${relPath}`);
  }
  const rel = normalizeRel(path.relative(rootReal, fullPath)) || ".";
  return { rootReal, fullPath, relPath: rel };
}

async function assertNoSymlinkEscape(rootReal: string, fullPath: string): Promise<void> {
  let realRoot = rootReal;
  try {
    realRoot = await fs.realpath(rootReal);
  } catch {
  }
  const checkTarget = existsSync(fullPath) ? fullPath : path.dirname(fullPath);
  const targetReal = await fs.realpath(checkTarget).catch(() => checkTarget);
  if (targetReal !== realRoot && !targetReal.startsWith(realRoot + path.sep)) {
    throw OrchError.badRequest("Symlink target escapes workspace root");
  }
}

async function createIgnoreFilter(rootReal: string) {
  const ig = ignore();
  for (const dir of SKIP_DIRS) {
    ig.add(dir);
    ig.add(`${dir}/`);
  }
  const gitignorePath = path.join(rootReal, ".gitignore");
  try {
    const raw = await fs.readFile(gitignorePath, "utf8");
    ig.add(raw);
  } catch {
  }
  return ig;
}

export async function listLocalWorkspaceFiles(
  rootDir: string,
  subDir?: string,
  maxEntries = MAX_DIR_ENTRIES,
): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
  const { rootReal, fullPath } = resolveLocalWorkspacePath(rootDir, subDir ?? ".");
  if (!existsSync(fullPath)) {
    return { entries: [], truncated: false };
  }
  await assertNoSymlinkEscape(rootReal, fullPath);

  const ig = await createIgnoreFilter(rootReal);
  const ignorePatterns = Array.from(SKIP_DIRS).map((d) => `**/${d}/**`);

  const rawEntries = await fg("**/*", {
    cwd: fullPath,
    dot: true,
    onlyFiles: false,
    markDirectories: false,
    followSymbolicLinks: false,
    stats: true,
    ignore: ignorePatterns,
  });

  const entries: DirEntryDto[] = [];
  let truncated = false;

  for (const item of rawEntries) {
    const absItem = path.join(fullPath, item.path);
    const relFromRoot = normalizeRel(path.relative(rootReal, absItem));
    const isDir = item.dirent.isDirectory();
    if (!relFromRoot || ig.ignores(isDir ? `${relFromRoot}/` : relFromRoot)) {
      continue;
    }
    entries.push({
      name: item.name,
      path: relFromRoot,
      isDir,
      sizeBytes: isDir ? null : item.stats?.size ?? null,
      modifiedAt: item.stats?.mtime ? item.stats.mtime.toISOString() : null,
    });
    if (entries.length >= maxEntries) {
      truncated = true;
      break;
    }
  }

  return { entries: sortDirEntries(entries), truncated };
}

export async function readLocalFileBytes(
  rootDir: string,
  relPath: string,
): Promise<{ bytes: Buffer; mime: string }> {
  const { rootReal, fullPath } = resolveLocalWorkspacePath(rootDir, relPath);
  const st = await fs.stat(fullPath).catch(() => null);
  if (!st || !st.isFile()) {
    throw OrchError.notFound(`File not found: ${relPath}`);
  }
  await assertNoSymlinkEscape(rootReal, fullPath);
  const bytes = await fs.readFile(fullPath);
  return { bytes, mime: detectMimeType(fullPath, bytes) };
}

export async function readLocalFileContent(
  rootDir: string,
  relPath: string,
): Promise<FileContentResponseDto> {
  const { rootReal, fullPath, relPath: normRel } = resolveLocalWorkspacePath(rootDir, relPath);
  const st = await fs.stat(fullPath).catch(() => null);
  if (!st || !st.isFile()) {
    throw OrchError.notFound(`File not found: ${relPath}`);
  }
  await assertNoSymlinkEscape(rootReal, fullPath);

  const handle = await fs.open(fullPath, "r");
  let bytes: Buffer;
  let truncated = false;
  try {
    const readLen = Math.min(st.size, MAX_TEXT_FILE_BYTES);
    bytes = Buffer.allocUnsafe(readLen);
    let offset = 0;
    while (offset < readLen) {
      const { bytesRead } = await handle.read(bytes, offset, readLen - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    bytes = bytes.subarray(0, offset);
    truncated = st.size > MAX_TEXT_FILE_BYTES;
  } finally {
    await handle.close();
  }

  const mime = detectMimeType(fullPath, bytes);
  const binary = isBinaryBuffer(bytes) || (!isTextMimeType(mime) && st.size > 0);
  const viewerKind = classifyViewerKind(normRel, mime, binary);

  return {
    path: normRel,
    mime,
    isBinary: binary,
    viewerKind,
    content: binary ? null : bytes.toString("utf8"),
    truncated,
    sizeBytes: st.size,
  };
}

export async function searchLocalWorkspaceFiles(
  rootDir: string,
  query: string,
  maxResults = MAX_SEARCH_RESULTS,
): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
  const needle = query.trim();
  if (!needle) {
    return { matches: [], truncated: false };
  }
  const { rootReal } = resolveLocalWorkspacePath(rootDir, ".");
  if (!existsSync(rootReal)) {
    return { matches: [], truncated: false };
  }
  await assertNoSymlinkEscape(rootReal, rootReal);

  const matches: FileSearchMatchDto[] = [];
  let truncated = false;
  const ig = await createIgnoreFilter(rootReal);
  const lowerNeedle = needle.toLowerCase();

  const allFiles = await fg("**/*", {
    cwd: rootReal,
    dot: true,
    onlyFiles: true,
    followSymbolicLinks: false,
    ignore: Array.from(SKIP_DIRS).map((d) => `**/${d}/**`),
  });

  for (const rel of allFiles) {
    const norm = normalizeRel(rel);
    if (ig.ignores(norm)) continue;
    if (norm.toLowerCase().includes(lowerNeedle)) {
      matches.push({ path: norm, line: null, text: null });
      if (matches.length >= maxResults) {
        return { matches, truncated: true };
      }
    }
  }

  const rgArgs = [
    "--json",
    "--ignore-case",
    "--fixed-strings",
    "--no-follow",
    "--max-count",
    "5",
    "--max-filesize",
    "512K",
    ...Array.from(SKIP_DIRS).flatMap((d) => ["--glob", `!${d}`]),
    "--",
    needle,
    ".",
  ];

  const remaining = maxResults - matches.length;
  const rgOut = await execFileAsync(resolvedRipgrepPath(), rgArgs, {
    cwd: rootReal,
    maxBuffer: 8 * 1024 * 1024,
  })
    .then((res) => res.stdout)
    .catch((err: unknown) => {
      const code = (err as { code?: number })?.code;
      const stdout = (err as { stdout?: string })?.stdout ?? "";
      if (code === 1) return "";
      if (stdout) return stdout;
      throw err;
    });

  if (rgOut) {
    const parsed = parseRipgrepJson(rgOut, remaining);
    for (const m of parsed.matches) {
      if (!ig.ignores(m.path)) {
        matches.push(m);
        if (matches.length >= maxResults) {
          truncated = true;
          break;
        }
      }
    }
    if (parsed.truncated) truncated = true;
  }

  return { matches, truncated };
}

export function getPowerShellConfig(): { shell: string; argsPrefix: string[] } {
  if (process.platform === "win32") {
    return { shell: "powershell.exe", argsPrefix: ["-NoProfile", "-Command"] };
  }
  return { shell: "pwsh", argsPrefix: ["-NoProfile", "-Command"] };
}

export async function initLocalGitRepo(dir: string): Promise<void> {
  await execFileAsync("git", ["init"], { cwd: dir });
}
