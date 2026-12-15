import { useEffect, useState } from "react";
import { readBinaryFile } from "./files";
import { useCurrentWorkspace } from "./workspaces";

const mediaUrlCache = new Map<string, string>();

export function clearMediaUrlCache(): void {
  for (const url of mediaUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  mediaUrlCache.clear();
}

export function useWorkspaceImageUrl(
  filePath: string | null | undefined,
  version = 0,
): string | null {
  const { workspacePath } = useCurrentWorkspace();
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
