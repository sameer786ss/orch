import { useEffect, useState } from "react";
import {
  diffChangeLabel,
  formatUnifiedPatch,
  type DiffChangeKind,
  type DiffHunkDto,
  type DiffLineDto,
  type FileDiffDocumentDto,
  type ToolDiffSummaryDto,
} from "@orch/protocol";

export type { DiffChangeKind };
export type DiffLine = DiffLineDto;
export type DiffHunk = DiffHunkDto;
export type FileDiffDocument = FileDiffDocumentDto;
export type ToolDiffSummary = ToolDiffSummaryDto;
export { diffChangeLabel, formatUnifiedPatch };

const diffCache = new Map<string, FileDiffDocument>();
let remoteDiffFetcher: ((toolCallId: string) => Promise<FileDiffDocument | null>) | null = null;

export function registerDiffFetcher(
  fetcher: (toolCallId: string) => Promise<FileDiffDocument | null>,
): void {
  remoteDiffFetcher = fetcher;
}

export function clearDiffCache(): void {
  diffCache.clear();
}

export function seedDiffCache(diffs?: Record<string, FileDiffDocument> | null): void {
  if (!diffs) return;
  for (const [id, doc] of Object.entries(diffs)) {
    diffCache.set(id, doc);
  }
}

export function peekDiffDocument(id: string): FileDiffDocument | null {
  return diffCache.get(id) ?? null;
}

export async function fetchDiffDocument(id: string): Promise<FileDiffDocument> {
  const cached = diffCache.get(id);
  if (cached) return cached;
  if (remoteDiffFetcher) {
    const fetched = await remoteDiffFetcher(id).catch(() => null);
    if (fetched) {
      diffCache.set(id, fetched);
      return fetched;
    }
  }
  return {
    path: id,
    kind: "modified",
    added: 0,
    removed: 0,
    truncated: false,
    hunks: [],
  };
}

export function formatDurationSeconds(ms?: number | null): string | null {
  if (!ms || ms < 500) return null;
  const secs = ms / 1000;
  return secs < 10 ? `${secs.toFixed(1)}s` : `${Math.round(secs)}s`;
}

export function useLiveDurationMs(
  active: boolean,
  durationMs?: number | null,
): number | null {
  const [elapsed, setElapsed] = useState<number | null>(durationMs ?? null);
  useEffect(() => {
    if (!active) {
      setElapsed(durationMs ?? null);
      return;
    }
    const start = Date.now() - (durationMs ?? 0);
    const id = window.setInterval(() => setElapsed(Date.now() - start), 500);
    return () => window.clearInterval(id);
  }, [active, durationMs]);
  return elapsed;
}
