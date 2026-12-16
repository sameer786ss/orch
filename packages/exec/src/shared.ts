import {
  AUDIO_EXTENSIONS,
  BINARY_EXTENSIONS,
  CODE_MIME_TYPES,
  IMAGE_VIEWER_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  MAX_SEARCH_RESULTS,
  OrchError,
  PDF_EXTENSIONS,
  TEXT_EXTENSIONS,
  VIDEO_EXTENSIONS,
  VISION_MIME_TYPES,
  fileExt,
  type DirEntryDto,
  type FileSearchMatchDto,
} from "@orch/protocol";
import mime from "mime-types";
import type { FileEditSpec } from "./types.ts";

export const MAX_COMMAND_OUTPUT_CHARS = 120_000;
export const MAX_VISION_IMAGE_BYTES = 8 * 1024 * 1024;

const TEXT_EXT_SET = new Set<string>([...TEXT_EXTENSIONS, ...MARKDOWN_EXTENSIONS]);
const NON_TEXT_EXT_SET = new Set<string>([
  ...BINARY_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
  ...PDF_EXTENSIONS,
  ...IMAGE_VIEWER_EXTENSIONS.filter((ext) => ext !== "svg"),
]);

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

interface RipgrepJsonMatch {
  type?: string;
  data?: {
    path?: { text?: string };
    line_number?: number;
    lines?: { text?: string };
  };
}

export function parseRipgrepJson(
  ndjson: string,
  maxResults = MAX_SEARCH_RESULTS,
): { matches: FileSearchMatchDto[]; truncated: boolean } {
  const matches: FileSearchMatchDto[] = [];
  for (const rawLine of ndjson.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let parsed: RipgrepJsonMatch;
    try {
      parsed = JSON.parse(trimmed) as RipgrepJsonMatch;
    } catch {
      continue;
    }
    if (parsed.type !== "match" || !parsed.data?.path?.text) continue;
    const relPath = parsed.data.path.text.replace(/^\.\//, "");
    const lineNum =
      typeof parsed.data.line_number === "number" ? parsed.data.line_number : null;
    const text = parsed.data.lines?.text
      ? parsed.data.lines.text.replace(/\r?\n$/, "").slice(0, 300)
      : null;
    matches.push({ path: relPath, line: lineNum, text });
    if (matches.length >= maxResults) {
      return { matches, truncated: true };
    }
  }
  return { matches, truncated: false };
}
