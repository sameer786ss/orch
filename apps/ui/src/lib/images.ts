import { useEffect, useState } from "react";
import { IS_WEB } from "./env";
import { native } from "./native";
import { transportFetch, type OrchTarget } from "./transport";
import { useWorkspaceStore, workspaceMode } from "./workspaces";

const MAX_MEDIA_CACHE = 64;
const mediaUrlCache = new Map<string, string>();

function getCachedMediaUrl(cacheKey: string): string | null {
  if (!cacheKey) return null;
  const existing = mediaUrlCache.get(cacheKey);
  if (!existing) return null;
  mediaUrlCache.delete(cacheKey);
  mediaUrlCache.set(cacheKey, existing);
  return existing;
}

function setCachedMediaUrl(cacheKey: string, objUrl: string): void {
  if (mediaUrlCache.has(cacheKey)) {
    const prev = mediaUrlCache.get(cacheKey);
    if (prev && prev !== objUrl) URL.revokeObjectURL(prev);
    mediaUrlCache.delete(cacheKey);
  } else if (mediaUrlCache.size >= MAX_MEDIA_CACHE) {
    const oldestKey = mediaUrlCache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldestUrl = mediaUrlCache.get(oldestKey);
      mediaUrlCache.delete(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
    }
  }
  mediaUrlCache.set(cacheKey, objUrl);
}

export function clearMediaUrlCache(): void {
  for (const objUrl of mediaUrlCache.values()) {
    URL.revokeObjectURL(objUrl);
  }
  mediaUrlCache.clear();
}

async function fetchObjectUrl(target: OrchTarget, cacheKey: string, url: string): Promise<string | null> {
  const existing = getCachedMediaUrl(cacheKey);
  if (existing) return existing;
  try {
    const resp = await transportFetch(target, url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const afterAwait = getCachedMediaUrl(cacheKey);
    if (afterAwait) return afterAwait;
    const objUrl = URL.createObjectURL(blob);
    setCachedMediaUrl(cacheKey, objUrl);
    return objUrl;
  } catch {
    return null;
  }
}

export function useBlobImageUrl(blobId: string | null | undefined): string | null {
  const current = useWorkspaceStore((s) => s.current);
  const target = workspaceMode(current);
  const cacheKey = blobId ? `blob:${target}:${blobId}` : "";
  const [url, setUrl] = useState<string | null>(() => getCachedMediaUrl(cacheKey));

  useEffect(() => {
    if (!blobId) {
      setUrl(null);
      return;
    }
    const existing = getCachedMediaUrl(cacheKey);
    if (existing) {
      setUrl(existing);
      return;
    }
    let cancelled = false;
    void fetchObjectUrl(target, cacheKey, `/cloud/blobs/${encodeURIComponent(blobId)}`).then((resolved) => {
      if (!cancelled) setUrl(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [blobId, cacheKey, target]);

  return url;
}

export function useWorkspaceImageUrl(path: string | null | undefined, version = 0): string | null {
  const current = useWorkspaceStore((s) => s.current);
  const target = workspaceMode(current);
  const wsPath = current?.path ?? "";
  const isLocal = !IS_WEB && current?.kind === "local";
  const localDirect =
    isLocal && path ? `${native.localFileUrl(path.startsWith("/") ? path : `${wsPath.replace(/[\\/]+$/, "")}/${path.replace(/^\/+/, "")}`)}?v=${version}` : null;
  const cacheKey = path ? `ws:${wsPath}:${path}:${version}` : "";
  const [url, setUrl] = useState<string | null>(() => localDirect ?? getCachedMediaUrl(cacheKey));

  useEffect(() => {
    if (!path) {
      setUrl(null);
      return;
    }
    if (localDirect) {
      setUrl(localDirect);
      return;
    }
    const existing = getCachedMediaUrl(cacheKey);
    if (existing) {
      setUrl(existing);
      return;
    }
    let cancelled = false;
    const qs = new URLSearchParams({ workspace: wsPath, path });
    void fetchObjectUrl(target, cacheKey, `/cloud/files/binary?${qs.toString()}`).then((resolved) => {
      if (!cancelled) setUrl(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [path, wsPath, localDirect, cacheKey, target]);

  return localDirect ?? url;
}
