import type { WorkspaceToolsConfig } from "@mastra/core/workspace";
import type { DirEntryDto, FileSearchMatchDto } from "@orch/protocol";
import { createWorkspacePathNormalizer, MAX_SEARCH_RESULTS } from "@orch/protocol";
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
    matches.push({
      path: relPath,
      line: lineNum,
      text,
    });
    if (matches.length >= maxResults) {
      return { matches, truncated: true };
    }
  }
  return { matches, truncated: false };
}

const WORKSPACE_WRITE_TOOLS = new Set([
  "mastra_workspace_write_file",
  "mastra_workspace_edit_file",
  "mastra_workspace_apply_patch",
  "mastra_workspace_ast_edit",
  "mastra_workspace_delete",
]);

export function createWorkspaceChangeHooks(opts: {
  rootPath?: string;
  onFileWritten?: (relPath: string) => void;
}): WorkspaceToolsConfig {
  const normalizePath = createWorkspacePathNormalizer(opts.rootPath);
  return {
    hooks: {
      afterToolCall: ({ workspaceToolName, input, error }) => {
        if (error || !opts.onFileWritten || !WORKSPACE_WRITE_TOOLS.has(workspaceToolName)) return;
        if (input && typeof input === "object" && "path" in input && typeof input.path === "string" && input.path.trim()) {
          opts.onFileWritten(normalizePath(input.path));
        }
      },
    },
  };
}
