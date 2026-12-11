import { useEffect, useState } from "react";
import type { DiffChangeKind, FileDiffDocument } from "@orch/api-client";
import { transportFetch } from "./transport";
import { useWorkspaceStore, workspaceMode } from "./workspaces";

const MAX_DIFF_CACHE = 64;
const diffCache = new Map<string, FileDiffDocument>();
const inflightDiffs = new Map<string, Promise<FileDiffDocument>>();

function diffCacheKey(target: string, blobId: string): string {
  return `${target}:${blobId}`;
}

function getCachedDiff(key: string): FileDiffDocument | null {
  const existing = diffCache.get(key);
  if (!existing) return null;
  diffCache.delete(key);
  diffCache.set(key, existing);
  return existing;
}

function setCachedDiff(key: string, doc: FileDiffDocument): void {
  if (diffCache.has(key)) {
    diffCache.delete(key);
  } else if (diffCache.size >= MAX_DIFF_CACHE) {
    const oldest = diffCache.keys().next().value;
    if (oldest !== undefined) diffCache.delete(oldest);
  }
  diffCache.set(key, doc);
}

export function clearDiffCache(): void {
  diffCache.clear();
  inflightDiffs.clear();
}

export function peekDiffDocument(blobId: string): FileDiffDocument | null {
  const target = workspaceMode(useWorkspaceStore.getState().current);
  return getCachedDiff(diffCacheKey(target, blobId));
}

export function fetchDiffDocument(blobId: string): Promise<FileDiffDocument> {
  const target = workspaceMode(useWorkspaceStore.getState().current);
  const key = diffCacheKey(target, blobId);
  const cached = getCachedDiff(key);
  if (cached) return Promise.resolve(cached);

  const pending = inflightDiffs.get(key);
  if (pending) return pending;

  const request = transportFetch(target, `/cloud/blobs/${encodeURIComponent(blobId)}`)
    .then(async (resp) => {
      if (!resp.ok) {
        throw new Error(`Failed to load diff (HTTP ${resp.status})`);
      }
      const doc = (await resp.json()) as FileDiffDocument;
      setCachedDiff(key, doc);
      return doc;
    })
    .finally(() => {
      inflightDiffs.delete(key);
    });

  inflightDiffs.set(key, request);
  return request;
}

export function diffChangeLabel(kind: DiffChangeKind): string {
  switch (kind) {
    case "created":
      return "Created";
    case "deleted":
      return "Deleted";
    case "modified":
      return "Modified";
  }
}

export function formatUnifiedPatch(doc: FileDiffDocument): string {
  const oldHeader = doc.changeKind === "created" ? "/dev/null" : `a/${doc.path}`;
  const newHeader = doc.changeKind === "deleted" ? "/dev/null" : `b/${doc.path}`;
  const lines: string[] = [`--- ${oldHeader}`, `+++ ${newHeader}`];
  for (const hunk of doc.hunks) {
    lines.push(hunk.header);
    for (const line of hunk.lines) {
      const prefix = line.kind === "add" ? "+" : line.kind === "remove" ? "-" : " ";
      lines.push(`${prefix}${line.text}`);
    }
  }
  return lines.join("\n");
}

export function formatDurationSeconds(ms?: number | null): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 1000) return null;
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function useLiveDurationMs(active: boolean, durationMs?: number | null): number | null {
  const [liveMs, setLiveMs] = useState<number | null>(() => (durationMs ?? null));

  useEffect(() => {
    if (!active) {
      setLiveMs(durationMs ?? null);
      return;
    }
    if (durationMs == null) {
      setLiveMs(null);
      return;
    }

    const baseMs = durationMs;
    const anchor = performance.now();
    setLiveMs(baseMs);

    const id = window.setInterval(() => {
      setLiveMs(baseMs + Math.max(0, Math.floor(performance.now() - anchor)));
    }, 1000);

    return () => {
      window.clearInterval(id);
    };
  }, [active, durationMs]);

  return active ? liveMs : (durationMs ?? null);
}
