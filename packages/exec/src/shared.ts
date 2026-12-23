import {
  AUDIO_EXTENSIONS,
  BINARY_EXTENSIONS,
  CODE_MIME_TYPES,
  IMAGE_VIEWER_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  MAX_SEARCH_RESULTS,
  OrchError,
  PDF_EXTENSIONS,
  SKIP_DIRS,
  TEXT_EXTENSIONS,
  VIDEO_EXTENSIONS,
  VISION_MIME_TYPES,
  fileExt,
  type DirEntryDto,
  type FileSearchMatchDto,
} from "@orch/protocol";
import mime from "mime-types";
import { randomUUID } from "node:crypto";
import type { CommandStatusResult, FileEditSpec } from "./types.ts";

export const MAX_COMMAND_OUTPUT_CHARS = 120_000;
export const MAX_VISION_IMAGE_BYTES = 8 * 1024 * 1024;

const BG_COMMAND_RETENTION_MS = 15 * 60_000;
const BG_COMMAND_MAX_ENTRIES = 200;

const TEXT_EXT_SET = new Set<string>([...TEXT_EXTENSIONS, ...MARKDOWN_EXTENSIONS]);
const NON_TEXT_EXT_SET = new Set<string>([
  ...BINARY_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  ...PDF_EXTENSIONS,
  ...IMAGE_VIEWER_EXTENSIONS.filter((ext) => ext !== "svg"),
]);

export function validateGitRepoUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw OrchError.badRequest("Invalid repository URL");
  }
  if (parsed.protocol !== "https:") {
    throw OrchError.badRequest("Only https:// repository URLs are allowed");
  }
  if (parsed.username || parsed.password) {
    throw OrchError.badRequest("Repository URL must not embed credentials");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const isIpv6 = host.includes(":");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "0.0.0.0" ||
    host.startsWith("127.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    (isIpv6 &&
      (host === "::1" ||
        host === "::" ||
        host.startsWith("fc") ||
        host.startsWith("fd") ||
        host.startsWith("fe80:") ||
        host.startsWith("::ffff:")))
  ) {
    throw OrchError.badRequest("Repository URL host is not allowed");
  }
  return parsed.toString();
}

export interface BgCommandEntry<TMeta> {
  id: string;
  ownerKey: string;
  meta: TMeta;
  output: string;
  exited: boolean;
  exitedAt: number | null;
  exitCode: number | null;
  donePromise: Promise<number>;
}

export class BgCommandRegistry<TMeta> {
  private readonly entries = new Map<string, BgCommandEntry<TMeta>>();

  pruneExited(): void {
    const cutoff = Date.now() - BG_COMMAND_RETENTION_MS;
    for (const [id, entry] of this.entries) {
      if (entry.exited && entry.exitedAt !== null && entry.exitedAt < cutoff) {
        this.entries.delete(id);
      }
    }
    if (this.entries.size > BG_COMMAND_MAX_ENTRIES) {
      for (const [id, entry] of this.entries) {
        if (this.entries.size <= BG_COMMAND_MAX_ENTRIES) break;
        if (entry.exited) this.entries.delete(id);
      }
    }
  }

  register(
    ownerKey: string,
    meta: TMeta,
    attach: (entry: BgCommandEntry<TMeta>) => Promise<number>,
    initialOutput = "",
  ): BgCommandEntry<TMeta> {
    this.pruneExited();
    const id = `cmd_${randomUUID().replace(/-/g, "")}`;
    const entry: BgCommandEntry<TMeta> = {
      id,
      ownerKey,
      meta,
      output: initialOutput,
      exited: false,
      exitedAt: null,
      exitCode: null,
      donePromise: Promise.resolve(0),
    };
    entry.donePromise = attach(entry).then((code) => {
      entry.exited = true;
      entry.exitedAt = Date.now();
      entry.exitCode = code;
      return code;
    });
    this.entries.set(id, entry);
    return entry;
  }

  get(commandId: string, ownerKey: string): BgCommandEntry<TMeta> {
    this.pruneExited();
    const entry = this.entries.get(commandId);
    if (!entry || entry.ownerKey !== ownerKey) {
      throw OrchError.notFound(`Command not found: ${commandId}`);
    }
    return entry;
  }

  deleteMatching(predicate: (entry: BgCommandEntry<TMeta>) => boolean): void {
    for (const [id, entry] of this.entries) {
      if (predicate(entry)) {
        this.entries.delete(id);
      }
    }
  }

  values(): IterableIterator<BgCommandEntry<TMeta>> {
    return this.entries.values();
  }

  clear(): void {
    this.entries.clear();
  }
}

export async function waitForEntryCompletion<TMeta>(
  entry: BgCommandEntry<TMeta>,
  waitMs: number,
): Promise<boolean> {
  if (entry.exited) return true;
  return Promise.race([
    entry.donePromise.then(() => true),
    new Promise<false>((resolve) => {
      const t = setTimeout(() => resolve(false), waitMs);
      t.unref();
    }),
  ]);
}

export async function resolveCommandStatus<TMeta>(
  entry: BgCommandEntry<TMeta>,
  waitSecs = 0,
): Promise<CommandStatusResult> {
  if (!entry.exited && waitSecs > 0) {
    await Promise.race([
      entry.donePromise,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.min(waitSecs, 30) * 1000);
        t.unref();
      }),
    ]);
  }
  return {
    commandId: entry.id,
    status: entry.exited ? "exited" : "running",
    exitCode: entry.exitCode,
    output: entry.output,
  };
}

export async function mergeFileAndContentSearch(
  needle: string,
  filePaths: Iterable<string>,
  searchContent: (query: string) => Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }>,
): Promise<{ matches: FileSearchMatchDto[]; truncated: boolean }> {
  const lowerNeedle = needle.toLowerCase();
  const matches: FileSearchMatchDto[] = [];

  for (const rel of filePaths) {
    if (rel.toLowerCase().includes(lowerNeedle)) {
      matches.push({ path: rel, line: null, text: null });
      if (matches.length >= MAX_SEARCH_RESULTS) {
        return { matches, truncated: true };
      }
    }
  }

  const contentMatches = await searchContent(needle);
  for (const m of contentMatches.matches) {
    matches.push(m);
    if (matches.length >= MAX_SEARCH_RESULTS) {
      return { matches, truncated: true };
    }
  }
  return { matches, truncated: contentMatches.truncated };
}

export function isBinaryBuffer(buf: Uint8Array): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function isTextMimeType(mimeType: string): boolean {
  const lower = mimeType.toLowerCase().split(";")[0]!.trim();
  return (
    lower.startsWith("text/") ||
    lower === "application/sql" ||
    lower === "application/graphql" ||
    lower === "application/x-ndjson" ||
    lower.includes("json") ||
    lower.includes("xml") ||
    lower.includes("javascript") ||
    lower.includes("typescript") ||
    lower.includes("svg") ||
    lower.includes("yaml") ||
    lower.includes("toml")
  );
}

export function isVisionMime(mimeType: string): boolean {
  return VISION_MIME_TYPES.has(mimeType.toLowerCase().split(";")[0]!.trim());
}

export function detectMimeType(filePath: string, sample?: Uint8Array): string {
  const sampleIsBinary = sample ? isBinaryBuffer(sample) : false;
  if (!sampleIsBinary) {
    const ext = fileExt(filePath);
    const codeMime = CODE_MIME_TYPES[ext];
    if (codeMime) {
      return codeMime.startsWith("text/") ? `${codeMime}; charset=utf-8` : codeMime;
    }
  }
  const byExt = mime.lookup(filePath);
  if (typeof byExt === "string" && byExt.length > 0) {
    if (!sampleIsBinary || !isTextMimeType(byExt)) {
      return byExt;
    }
  }
  if (sampleIsBinary) {
    return "application/octet-stream";
  }
  return "text/plain; charset=utf-8";
}

export function isBinaryFile(
  filePath: string,
  mimeType: string,
  sample: Uint8Array,
  sizeBytes: number,
): boolean {
  if (sizeBytes === 0) return false;
  if (isBinaryBuffer(sample)) return true;
  const ext = fileExt(filePath);
  if (TEXT_EXT_SET.has(ext)) return false;
  if (NON_TEXT_EXT_SET.has(ext)) return true;
  const lower = mimeType.toLowerCase().split(";")[0]!.trim();
  if (isTextMimeType(lower)) return false;
  return (
    lower.startsWith("image/") ||
    lower.startsWith("video/") ||
    lower.startsWith("audio/") ||
    lower.startsWith("font/") ||
    lower === "application/pdf" ||
    lower === "application/octet-stream"
  );
}

export function sortDirEntries(entries: DirEntryDto[]): DirEntryDto[] {
  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
}

export function appendBoundedOutput(current: string, chunk: string): string {
  const next = current + chunk;
  if (next.length <= MAX_COMMAND_OUTPUT_CHARS) return next;
  return `...[truncated earlier output]...\n${next.slice(-MAX_COMMAND_OUTPUT_CHARS)}`;
}

export function sliceTextLines(
  rawText: string,
  startLine?: number,
  endLine?: number,
): { content: string; startLine: number; endLine: number; totalLines: number; truncated: boolean } {
  const lines = rawText.split(/\r?\n/);
  const totalLines = lines.length;
  const start = Math.max(1, startLine ?? 1);
  const maxDefaultLines = 400;
  const end = Math.min(totalLines, endLine ?? start + maxDefaultLines - 1);
  const slice = lines.slice(start - 1, end);
  const numbered = slice.map((line, idx) => `${start + idx}: ${line}`).join("\n");
  return {
    content: numbered,
    startLine: start,
    endLine: Math.max(start, end),
    totalLines,
    truncated: end < totalLines,
  };
}

export function applyExactReplacement(
  source: string,
  target: string,
  replacement: string,
  filePath: string,
): string {
  if (!target) {
    throw OrchError.badRequest("Replacement target must not be empty");
  }
  const firstIdx = source.indexOf(target);
  if (firstIdx < 0) {
    throw OrchError.badRequest(`Target text not found in ${filePath}`);
  }
  const secondIdx = source.indexOf(target, firstIdx + target.length);
  if (secondIdx >= 0) {
    throw OrchError.badRequest(
      `Target text matched multiple locations in ${filePath}; include more surrounding context`,
    );
  }
  return source.slice(0, firstIdx) + replacement + source.slice(firstIdx + target.length);
}

export function applyMultiReplacements(
  source: string,
  edits: FileEditSpec[],
  filePath: string,
): string {
  if (edits.length === 0) {
    throw OrchError.badRequest("edits array must not be empty");
  }
  const ranges: Array<{ start: number; end: number; replacement: string }> = [];
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i]!;
    if (!edit.target) {
      throw OrchError.badRequest(`Edit #${i + 1} target must not be empty`);
    }
    const start = source.indexOf(edit.target);
    if (start < 0) {
      throw OrchError.badRequest(`Edit #${i + 1} target not found in ${filePath}`);
    }
    const second = source.indexOf(edit.target, start + edit.target.length);
    if (second >= 0) {
      throw OrchError.badRequest(
        `Edit #${i + 1} target matched multiple locations in ${filePath}`,
      );
    }
    ranges.push({ start, end: start + edit.target.length, replacement: edit.replacement });
  }

  ranges.sort((a, b) => a.start - b.start);
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i]!.start < ranges[i - 1]!.end) {
      throw OrchError.badRequest(`Overlapping edits detected in ${filePath}`);
    }
  }

  let cursor = 0;
  let out = "";
  for (const r of ranges) {
    out += source.slice(cursor, r.start) + r.replacement;
    cursor = r.end;
  }
  out += source.slice(cursor);
  return out;
}

export function buildGrepArgs(
  query: string,
  target: string,
  opts?: { isRegex?: boolean; glob?: string },
): string[] {
  return [
    "-rnHIi",
    opts?.isRegex ? "-E" : "-F",
    "-m",
    "10",
    ...Array.from(SKIP_DIRS, (d) => `--exclude-dir=${d}`),
    ...(opts?.glob ? [`--include=${opts.glob}`] : []),
    "--",
    query,
    target,
  ];
}

export function parseGrepOutput(
  stdout: string,
  maxResults = MAX_SEARCH_RESULTS,
  shouldIgnore?: (relPath: string) => boolean,
): { matches: FileSearchMatchDto[]; truncated: boolean } {
  const matches: FileSearchMatchDto[] = [];
  for (const rawLine of stdout.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (!line) continue;
    const match = /^(.+?):(\d+):(.*)$/.exec(line);
    if (!match) continue;
    const relPath = match[1]!.replace(/\\/g, "/").replace(/^\.\//, "");
    if (!relPath || shouldIgnore?.(relPath)) continue;
    const lineNum = Number.parseInt(match[2]!, 10);
    const text = match[3]!.slice(0, 300);
    matches.push({
      path: relPath,
      line: Number.isFinite(lineNum) ? lineNum : null,
      text,
    });
    if (matches.length >= maxResults) {
      return { matches, truncated: true };
    }
  }
  return { matches, truncated: false };
}
