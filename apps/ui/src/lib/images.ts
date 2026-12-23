import { useEffect, useState } from "react";
import { readBinaryFile } from "./files";
import { useCurrentWorkspace } from "./workspaces";

const MAX_MEDIA_CACHE_ENTRIES = 64;
const mediaUrlCache = new Map<string, string>();

function putCachedUrl(prefix: string, cacheKey: string, url: string): void {
  for (const [k, existing] of mediaUrlCache) {
    if (k.startsWith(prefix) && k !== cacheKey) {
      URL.revokeObjectURL(existing);
      mediaUrlCache.delete(k);
    }
  }
  if (mediaUrlCache.has(cacheKey)) {
    const prev = mediaUrlCache.get(cacheKey)!;
    if (prev !== url) URL.revokeObjectURL(prev);
    mediaUrlCache.delete(cacheKey);
  }
  mediaUrlCache.set(cacheKey, url);
  while (mediaUrlCache.size > MAX_MEDIA_CACHE_ENTRIES) {
    const oldestKey = mediaUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = mediaUrlCache.get(oldestKey);
    mediaUrlCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
}

export function clearMediaUrlCache(): void {
  for (const url of mediaUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  mediaUrlCache.clear();
}

export function useWorkspaceMediaUrl(
  filePath: string | null | undefined,
  version = 0,
  mime?: string,
): string | null {
  const { workspacePath } = useCurrentWorkspace();
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!filePath) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    const prefix = `file:${workspacePath}:${filePath}:${mime ?? ""}:v`;
    const cacheKey = `${prefix}${version}`;
    const cached = mediaUrlCache.get(cacheKey);
    if (cached) {
      mediaUrlCache.delete(cacheKey);
      mediaUrlCache.set(cacheKey, cached);
      setSrc(cached);
      return;
    }

    void readBinaryFile(filePath)
      .then((buf) => {
        if (cancelled) return;
        const url = URL.createObjectURL(mime ? new Blob([buf], { type: mime }) : new Blob([buf]));
        putCachedUrl(prefix, cacheKey, url);
        setSrc(url);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });

    return () => {
      cancelled = true;
    };
  }, [filePath, workspacePath, version, mime]);

  return src;
}

export const useWorkspaceImageUrl = useWorkspaceMediaUrl;
