import { useEffect, useState, useSyncExternalStore } from "react";
import { IS_WEB } from "./env";
import { native } from "./native";
import { transportFetch, type OrchTarget } from "./transport";
import { useWorkspaceStore, workspaceMode } from "./workspaces";

const mediaUrlCache = new Map<string, string>();
const listeners = new Set<() => void>();
let cacheEpoch = 0;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getEpoch(): number {
  return cacheEpoch;
}

export function clearImageCache(): void {
  cacheEpoch += 1;
  for (const url of mediaUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  mediaUrlCache.clear();
  for (const fn of listeners) fn();
}

async function fetchObjectUrl(target: OrchTarget, cacheKey: string, url: string): Promise<string | null> {
  const existing = mediaUrlCache.get(cacheKey);
  if (existing) return existing;
  try {
    const resp = await transportFetch(target, url);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const objUrl = URL.createObjectURL(blob);
    mediaUrlCache.set(cacheKey, objUrl);
    return objUrl;
  } catch {
    return null;
  }
}

export function useBlobImageUrl(blobId: string | null | undefined): string | null {
  const current = useWorkspaceStore((s) => s.current);
  const target = workspaceMode(current);
  const cacheKey = blobId ? `blob:${target}:${blobId}` : "";
  const [url, setUrl] = useState<string | null>(() => (cacheKey ? mediaUrlCache.get(cacheKey) ?? null : null));

  useEffect(() => {
    if (!blobId) {
      setUrl(null);
      return;
    }
    const existing = mediaUrlCache.get(cacheKey);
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
  const epoch = useSyncExternalStore(subscribe, getEpoch, getEpoch);
  const current = useWorkspaceStore((s) => s.current);
  const target = workspaceMode(current);
  const wsPath = current?.path ?? "";
  const isLocal = !IS_WEB && current?.kind === "local";
  const localDirect =
    isLocal && path ? `${native.localFileUrl(path.startsWith("/") ? path : `${wsPath.replace(/[\\/]+$/, "")}/${path.replace(/^\/+/, "")}`)}?v=${version}&e=${epoch}` : null;
  const cacheKey = path ? `ws:${wsPath}:${path}:${version}:${epoch}` : "";
  const [url, setUrl] = useState<string | null>(() => localDirect ?? (cacheKey ? mediaUrlCache.get(cacheKey) ?? null : null));

  useEffect(() => {
    if (!path) {
      setUrl(null);
      return;
    }
    if (localDirect) {
      setUrl(localDirect);
      return;
    }
    const existing = mediaUrlCache.get(cacheKey);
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
