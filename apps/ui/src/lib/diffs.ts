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
  if (!remoteDiffFetcher) {
    throw new Error("Diff fetcher not registered");
  }
  const fetched = await remoteDiffFetcher(id);
  if (!fetched) {
    throw new Error(`Diff not found for ${id}`);
  }
  diffCache.set(id, fetched);
  return fetched;
}

export function formatDurationSeconds(
  ms?: number | null,
  live = false,
): string | null {
  if (ms == null || ms < 0) return null;
  if (ms < 1000) return live ? null : "<1s";
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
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
    const base = Math.max(0, durationMs ?? 0);
    const start = Date.now() - base;
    setElapsed(base);
    const id = window.setInterval(() => setElapsed(Date.now() - start), 500);
    return () => window.clearInterval(id);
  }, [active, durationMs]);
  return active ? elapsed : (durationMs ?? null);
}
