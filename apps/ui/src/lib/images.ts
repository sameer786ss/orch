import { downloadUploadBlob } from "@orch/api-client";
import { useEffect, useState } from "react";
import { readBinaryFile } from "./files";
import { api } from "./transport";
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
  workspaceUri: string,
  uploadKey: string,
): Promise<string> {
  const key = `upload:${workspaceUri}:${uploadKey}`;
  const hit = mediaUrlCache.get(key);
  if (hit) return hit;

  const existing = inflight.get(key);
  if (existing) return existing;

  const job = (async () => {
    const blob = await downloadUploadBlob(api, { workspaceUri, key: uploadKey });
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
  const workspaceUri = useWorkspaceStore((s) => s.activePath());
  const cacheKey = uploadKey ? `upload:${workspaceUri}:${uploadKey}` : null;
  const [src, setSrc] = useState<string | null>(() =>
    cacheKey ? (mediaUrlCache.get(cacheKey) ?? null) : null,
  );

  useEffect(() => {
    if (!uploadKey) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    void fetchUploadObjectUrl(workspaceUri, uploadKey)
      .then((url) => {
        if (!cancelled) setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [uploadKey, workspaceUri]);

  return src;
}

export function useWorkspaceImageUrl(
  filePath: string | null | undefined,
  version = 0,
): string | null {
  const workspacePath = useWorkspaceStore((s) => s.activePath());
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!filePath) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    const cacheKey = `file:${workspacePath}:${filePath}:v${version}`;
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
  }, [filePath, workspacePath, version]);

  return src;
}
