import type { DirEntryDto, FileSearchMatchDto } from "@orch/protocol";
import { MAX_SEARCH_RESULTS } from "@orch/protocol";
import mime from "mime-types";

export function isBinaryBuffer(buf: Uint8Array): boolean {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export function isTextMimeType(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return (
    lower.startsWith("text/") ||
    lower.includes("json") ||
    lower.includes("xml") ||
    lower.includes("javascript") ||
    lower.includes("typescript") ||
    lower.includes("svg") ||
    lower.includes("yaml") ||
    lower.includes("toml")
  );
}

export function detectMimeType(filePath: string, sample?: Uint8Array): string {
  const byExt = mime.lookup(filePath);
  if (typeof byExt === "string" && byExt.length > 0) {
    return byExt;
  }
  if (sample && isBinaryBuffer(sample)) {
    return "application/octet-stream";
  }
  return "text/plain; charset=utf-8";
}

export function sortDirEntries(entries: DirEntryDto[]): DirEntryDto[] {
  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.path.localeCompare(b.path);
  });
}

export function parseRipgrepLines(
  stdout: string,
  maxResults = MAX_SEARCH_RESULTS,
): { matches: FileSearchMatchDto[]; truncated: boolean } {
  const matches: FileSearchMatchDto[] = [];
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const firstColon = line.indexOf(":");
    const secondColon = firstColon === -1 ? -1 : line.indexOf(":", firstColon + 1);
    if (firstColon === -1 || secondColon === -1) continue;
    const file = line.slice(0, firstColon).replace(/^\.\//, "");
    const lineNum = Number.parseInt(line.slice(firstColon + 1, secondColon), 10);
    const text = line.slice(secondColon + 1).trimEnd().slice(0, 300);
    matches.push({
      path: file,
      line: Number.isFinite(lineNum) ? lineNum : null,
      text,
    });
    if (matches.length >= maxResults) {
      return { matches, truncated: true };
    }
  }
  return { matches, truncated: false };
}

export function sanitizeUploadName(fileName: string): string {
  return fileName.replace(/[^a-zA-Z0-9._-]/g, "_") || "upload.bin";
}
