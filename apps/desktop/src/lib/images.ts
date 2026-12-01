import { useEffect, useState, useSyncExternalStore } from "react";
import { platform } from "./platform";

let cacheEpoch = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getEpoch(): number {
  return cacheEpoch;
}

export function clearImageCache(): void {
  cacheEpoch += 1;
  platform.clearMediaCache();
  for (const fn of listeners) fn();
}

export function useBlobImageUrl(blobId: string | null | undefined): string | null {
  const sync = blobId ? platform.syncBlobImageUrl(blobId) : null;
  const [asyncUrl, setAsyncUrl] = useState<string | null>(sync);

  useEffect(() => {
    if (!blobId) {
      setAsyncUrl(null);
      return;
    }
    const immediate = platform.syncBlobImageUrl(blobId);
    setAsyncUrl(immediate);
    if (immediate || !platform.isWeb) return;
    let cancelled = false;
    void platform.resolveBlobImageUrl(blobId).then((url) => {
      if (!cancelled) setAsyncUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [blobId]);

  return sync ?? asyncUrl;
}

export function useWorkspaceImageUrl(path: string | null | undefined, version = 0): string | null {
  const epoch = useSyncExternalStore(subscribe, getEpoch, getEpoch);
  const sync = path ? platform.syncWorkspaceImageUrl(path, version, epoch) : null;
  const [asyncUrl, setAsyncUrl] = useState<string | null>(sync);

  useEffect(() => {
    if (!path) {
      setAsyncUrl(null);
      return;
    }
    const immediate = platform.syncWorkspaceImageUrl(path, version, epoch);
    setAsyncUrl(immediate);
    if (immediate || !platform.isWeb) return;
    let cancelled = false;
    void platform.resolveWorkspaceImageUrl(path, version, epoch).then((url) => {
      if (!cancelled) setAsyncUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [path, version, epoch]);

  return sync ?? asyncUrl;
}
