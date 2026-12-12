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
import { execFile } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { OrchError } from "../errors.ts";
import {
  detectMimeType,
  isBinaryBuffer,
  isTextMimeType,
  parseRipgrepLines,
  sortDirEntries,
} from "./shared.ts";

const execFileAsync = promisify(execFile);

export async function initLocalGitRepo(rootDir: string): Promise<void> {
  await execFileAsync("git", ["init", "-q"], { cwd: rootDir });
}

export function expandUserPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return path.resolve(trimmed);
}

export function resolveLocalDirectory(rawPath: string): {
  path: string;
  exists: boolean;
  isDir: boolean;
} {
  const resolved = expandUserPath(rawPath);
  if (!existsSync(resolved)) {
    return { path: resolved, exists: false, isDir: false };
  }
  const st = statSync(resolved);
  return {
    path: realpathSync(resolved),
    exists: true,
    isDir: st.isDirectory(),
  };
}

export async function resolveConfinedPath(
  rootDir: string,
  relativePath = ".",
): Promise<{ root: string; fullPath: string; relPath: string }> {
  const root = await fs.realpath(rootDir);
  const cleaned = relativePath.trim() || ".";
  const candidate = path.resolve(root, cleaned);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw OrchError.badRequest(`Path escapes workspace root: ${relativePath}`);
  }
  let resolved = candidate;
  if (existsSync(candidate)) {
    resolved = await fs.realpath(candidate);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw OrchError.badRequest(`Symlink escapes workspace root: ${relativePath}`);
    }
  }
  const rel = path.relative(root, resolved).split(path.sep).join("/") || ".";
  return { root, fullPath: resolved, relPath: rel };
}

export async function listLocalWorkspaceFiles(
  rootDir: string,
  dir?: string,
): Promise<{ entries: DirEntryDto[]; truncated: boolean }> {
  const { root, fullPath } = await resolveConfinedPath(rootDir, dir || ".");
  const entries: DirEntryDto[] = [];
  let truncated = false;

  if (dir && dir !== "." && dir !== "/") {
    const items = await fs.readdir(fullPath, { withFileTypes: true });
    for (const item of items) {
      if (item.isDirectory() && SKIP_DIRS.has(item.name)) continue;
      if (entries.length >= MAX_DIR_ENTRIES) {
        truncated = true;
        break;
      }
      const itemPath = path.join(fullPath, item.name);
      const st = await fs.lstat(itemPath).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      entries.push({
        name: item.name,
        path: path.relative(root, itemPath).split(path.sep).join("/"),
        isDir: item.isDirectory(),
        sizeBytes: item.isDirectory() ? null : st.size,
        modifiedAt: st.mtime.toISOString(),
      });
    }
    return { entries: sortDirEntries(entries), truncated };
  }

  // Recursive breadth-first scan across workspace root up to MAX_DIR_ENTRIES
  const queue: string[] = [root];
  while (queue.length > 0 && !truncated) {
    const current = queue.shift()!;
    const items = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const item of items) {
      if (item.isDirectory() && SKIP_DIRS.has(item.name)) continue;
      const itemPath = path.join(current, item.name);
      const st = await fs.lstat(itemPath).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      const rel = path.relative(root, itemPath).split(path.sep).join("/");
      entries.push({
        name: item.name,
        path: rel,
        isDir: item.isDirectory(),
        sizeBytes: item.isDirectory() ? null : st.size,
        modifiedAt: st.mtime.toISOString(),
      });
      if (entries.length >= MAX_DIR_ENTRIES) {
        truncated = true;
        break;
      }
      if (item.isDirectory()) {
        queue.push(itemPath);
      }
    }
  }

  return { entries: sortDirEntries(entries), truncated };
}

export async function readLocalFileContent(
  rootDir: string,
  filePath: string,
): Promise<FileContentResponseDto> {
  const { fullPath, relPath } = await resolveConfinedPath(rootDir, filePath);
  const st = await fs.stat(fullPath).catch(() => null);
  if (!st || !st.isFile()) {
    throw OrchError.notFound(`File not found: ${filePath}`);
  }
  const raw = await fs.readFile(fullPath);
  const mimeType = detectMimeType(fullPath, raw);
  const binary = isBinaryBuffer(raw) || !isTextMimeType(mimeType);

  if (binary) {
    return {
      path: relPath,
      mime: mimeType,
      isBinary: true,
      viewerKind: classifyViewerKind(relPath, mimeType, true),
      content: null,
      truncated: false,
      sizeBytes: st.size,
    };
  }

  const truncated = raw.length > MAX_TEXT_FILE_BYTES;
  const textSlice = truncated ? raw.subarray(0, MAX_TEXT_FILE_BYTES) : raw;
  return {
    path: relPath,
    mime: mimeType,
    isBinary: false,
    viewerKind: classifyViewerKind(relPath, mimeType, false),
    content: textSlice.toString("utf8"),
    truncated,
    sizeBytes: st.size,
  };
}

export async function readLocalFileBytes(
  rootDir: string,
  filePath: string,
): Promise<{ bytes: Buffer; mime: string }> {
  const { fullPath } = await resolveConfinedPath(rootDir, filePath);
  const st = await fs.stat(fullPath).catch(() => null);
  if (!st || !st.isFile()) {
    throw OrchError.notFound(`File not found: ${filePath}`);
  }
  const bytes = await fs.readFile(fullPath);
  return { bytes, mime: detectMimeType(fullPath, bytes) };
}

export async function searchLocalWorkspaceFiles(
  rootDir: string,
  query: string,
): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
  const q = query.trim();
  if (!q) return { matches: [], truncated: false };
  const { root } = await resolveConfinedPath(rootDir, ".");
  const matches: FileSearchMatchDto[] = [];

  // Prefer ripgrep when available on PATH
  try {
    const args = [
      "--line-number",
      "--no-heading",
      "--color",
      "never",
      "--ignore-case",
      "--fixed-strings",
      "--max-count",
      "5",
      ...Array.from(SKIP_DIRS).flatMap((d) => ["--glob", `!${d}/**`]),
      q,
      ".",
    ];
    const { stdout } = await execFileAsync("rg", args, {
      cwd: root,
      maxBuffer: 2 * 1024 * 1024,
    });
    return parseRipgrepLines(stdout, MAX_SEARCH_RESULTS);
  } catch (err) {
    const code = (err as { code?: string | number }).code;
    // Exit status 1 means "no matches" in rg
    if (code === 1) return { matches: [], truncated: false };
  }

  // Fallback JS recursive filename & content search if rg is unavailable
  const lower = q.toLowerCase();
  const { entries } = await listLocalWorkspaceFiles(root);
  for (const entry of entries) {
    if (matches.length >= MAX_SEARCH_RESULTS) {
      return { matches, truncated: true };
    }
    if (entry.path.toLowerCase().includes(lower)) {
      matches.push({ path: entry.path, line: null, text: null });
    }
    if (entry.isDir || (entry.sizeBytes ?? 0) > 512_000) continue;
    try {
      const buf = await fs.readFile(path.join(root, entry.path));
      if (isBinaryBuffer(buf)) continue;
      const lines = buf.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (lines[i]!.toLowerCase().includes(lower)) {
          matches.push({
            path: entry.path,
            line: i + 1,
            text: lines[i]!.trimEnd().slice(0, 300),
          });
          if (matches.length >= MAX_SEARCH_RESULTS) {
            return { matches, truncated: true };
          }
        }
      }
    } catch {
      // Skip unreadable file
    }
  }
  return { matches, truncated: false };
}
