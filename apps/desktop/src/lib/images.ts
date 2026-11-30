import { useSyncExternalStore } from "react";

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
  for (const fn of listeners) fn();
}

function orchMediaOrigin(): string {
  if (typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent)) {
    return "http://orch-media.localhost";
  }
  return "orch-media://localhost";
}

export function orchMediaBlobUrl(blobId: string): string {
  return `${orchMediaOrigin()}/blob/${encodeURIComponent(blobId)}`;
}

export function orchMediaFileUrl(path: string, version = 0): string {
  const params = new URLSearchParams({ path });
  if (version > 0 || cacheEpoch > 0) {
    params.set("v", `${cacheEpoch}-${version}`);
  }
  return `${orchMediaOrigin()}/file?${params.toString()}`;
}

export function useWorkspaceImageUrl(path: string | null | undefined, version = 0): string | null {
  const epoch = useSyncExternalStore(subscribe, getEpoch, getEpoch);
  if (!path) return null;
  const params = new URLSearchParams({ path });
  if (version > 0 || epoch > 0) {
    params.set("v", `${epoch}-${version}`);
  }
  return `${orchMediaOrigin()}/file?${params.toString()}`;
}
