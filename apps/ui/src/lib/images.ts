import { useEffect, useState } from "react";
import { readBinaryFile } from "./files";
import { authorizedFetch, type OrchTarget } from "./transport";
import { useWorkspaceStore } from "./workspaces";

const mediaUrlCache = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();

export function clearMediaUrlCache(): void {
  for (const url of mediaUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  mediaUrlCache.clear();
  inflight.clear();
}

async function fetchUploadObjectUrl(
  target: OrchTarget,
  workspaceUri: string,
  uploadKey: string,
): Promise<string> {
  const key = `upload:${target}:${workspaceUri}:${uploadKey}`;
  const hit = mediaUrlCache.get(key);
  if (hit) return hit;

  const existing = inflight.get(key);
  if (existing) return existing;

  const job = (async () => {
    const qs = new URLSearchParams({ workspaceUri, key: uploadKey });
    const resp = await authorizedFetch(target, `/v1/uploads?${qs.toString()}`);
    if (!resp.ok) throw new Error(`Failed to fetch upload (${resp.status})`);
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    mediaUrlCache.set(key, url);
    return url;
  })().finally(() => {
    inflight.delete(key);
  });

  inflight.set(key, job);
  return job;
}

export function useUploadImageUrl(uploadKey: string | null | undefined): string | null {
  const target = useWorkspaceStore((s) => s.activeTarget());
  const workspaceUri = useWorkspaceStore((s) => s.activePath());
  const cacheKey = uploadKey ? `upload:${target}:${workspaceUri}:${uploadKey}` : null;
  const [src, setSrc] = useState<string | null>(() =>
    cacheKey ? (mediaUrlCache.get(cacheKey) ?? null) : null,
  );

  useEffect(() => {
    if (!uploadKey) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    void fetchUploadObjectUrl(target, workspaceUri, uploadKey)
      .then((url) => {
        if (!cancelled) setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [uploadKey, target, workspaceUri]);

  return src;
}

export function useWorkspaceImageUrl(
  filePath: string | null | undefined,
  version = 0,
): string | null {
  const target = useWorkspaceStore((s) => s.activeTarget());
  const workspacePath = useWorkspaceStore((s) => s.activePath());
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!filePath) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    const cacheKey = `file:${target}:${workspacePath}:${filePath}:v${version}`;
    const cached = mediaUrlCache.get(cacheKey);
    if (cached) {
      setSrc(cached);
      return;
    }

    void readBinaryFile(filePath)
      .then((buf) => {
        if (cancelled) return;
        const url = URL.createObjectURL(new Blob([buf]));
        mediaUrlCache.set(cacheKey, url);
        setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });

    return () => {
      cancelled = true;
    };
  }, [filePath, target, workspacePath, version]);

  return src;
}
