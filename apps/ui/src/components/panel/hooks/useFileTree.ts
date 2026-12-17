import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDebouncedCallback } from "use-debounce";
import type { DirEntryDto, FileListResponseDto } from "@orch/api-client";
import { registerAuthResetHandler } from "../../../lib/authReset";
import { listWorkspaceDir } from "../../../lib/files";
import { queryClient } from "../../../lib/queryClient";
import { errorMessage } from "../../../lib/transport";
import { useCurrentWorkspace } from "../../../lib/workspaces";

export const ROOT = "";

export interface TreeRow {
  entry: DirEntryDto;
  depth: number;
  parent: string;
}

interface TreeCache {
  workspacePath: string;
  listings: Record<string, FileListResponseDto>;
  expanded: ReadonlySet<string>;
}

let treeCache: TreeCache | null = null;
registerAuthResetHandler(() => {
  treeCache = null;
});

function without(set: ReadonlySet<string>, ...paths: string[]): Set<string> {
  const next = new Set(set);
  paths.forEach((p) => next.delete(p));
  return next;
}

export function useFileTree() {
  const { workspacePath } = useCurrentWorkspace();
  const initialHit =
    treeCache && treeCache.workspacePath === workspacePath ? treeCache : null;

  const [listings, setListings] = useState<Record<string, FileListResponseDto>>(
    () => initialHit?.listings ?? {},
  );
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => initialHit?.expanded ?? new Set(),
  );
  const [error, setError] = useState<string | null>(null);

  const listingsRef = useRef(listings);
  const expandedRef = useRef(expanded);
  useLayoutEffect(() => {
    listingsRef.current = listings;
    expandedRef.current = expanded;
  });
  const reqSeqRef = useRef(0);
  const firstRun = useRef(true);

  const refresh = useCallback(async () => {
    if (!workspacePath) {
      setListings({});
      setExpanded(new Set());
      setError(null);
      treeCache = null;
      return;
    }
    const seq = ++reqSeqRef.current;
    const paths = [ROOT, ...expandedRef.current];
    const results = await Promise.allSettled(paths.map((path) => listWorkspaceDir(path)));
    if (seq !== reqSeqRef.current) return;

    const next: Record<string, FileListResponseDto> = {};
    const gone: string[] = [];
    let rootError: string | null = null;
    results.forEach((result, i) => {
      if (result.status === "fulfilled") next[paths[i]] = result.value;
      else if (paths[i] === ROOT) rootError = errorMessage(result.reason);
      else gone.push(paths[i]);
    });

    const nextExpanded = gone.length ? without(expandedRef.current, ...gone) : expandedRef.current;
    setListings(next);
    setError(rootError);
    if (gone.length) setExpanded(nextExpanded);
    if (!rootError) {
      treeCache = { workspacePath, listings: next, expanded: nextExpanded };
    }
  }, [workspacePath]);

  const refreshSoon = useDebouncedCallback(refresh, 300);

  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      if (!initialHit) void refresh();
    } else if (treeCache?.workspacePath !== workspacePath) {
      setListings({});
      setExpanded(new Set());
      setError(null);
      void refresh();
    }

    const unsub = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "invalidate" &&
        Array.isArray(event.query.queryKey) &&
        event.query.queryKey[0] === "files" &&
        event.query.queryKey[1] === workspacePath
      ) {
        refreshSoon();
      }
    });
    return () => {
      refreshSoon.cancel();
      unsub();
    };
  }, [workspacePath, refresh, refreshSoon, initialHit]);

  const expand = useCallback(
    async (path: string) => {
      if (expandedRef.current.has(path)) return;
      const nextExpanded = new Set(expandedRef.current).add(path);
      setExpanded(nextExpanded);
      if (listingsRef.current[path]) {
        if (treeCache && treeCache.workspacePath === workspacePath) {
          treeCache = { ...treeCache, expanded: nextExpanded };
        }
        return;
      }
      const seq = reqSeqRef.current;
      try {
        const listing = await listWorkspaceDir(path);
        if (seq !== reqSeqRef.current) return;
        setListings((prev) => {
          const nextListings = { ...prev, [path]: listing };
          if (workspacePath) {
            treeCache = { workspacePath, listings: nextListings, expanded: expandedRef.current };
          }
          return nextListings;
        });
      } catch (e) {
        if (seq !== reqSeqRef.current) return;
        setExpanded((prev) => without(prev, path));
        setError(errorMessage(e));
      }
    },
    [workspacePath],
  );

  const collapse = useCallback(
    (path: string) => {
      setExpanded((prev) => {
        const next = without(prev, path);
        if (treeCache && treeCache.workspacePath === workspacePath) {
          treeCache = { ...treeCache, expanded: next };
        }
        return next;
      });
    },
    [workspacePath],
  );

  const rows = useMemo<TreeRow[]>(() => {
    const out: TreeRow[] = [];
    const walk = (dir: string, depth: number) => {
      const entries = listings[dir]?.entries ?? [];
      for (const entry of entries) {
        out.push({ entry, depth, parent: dir });
        if (entry.isDir && expanded.has(entry.path)) walk(entry.path, depth + 1);
      }
    };
    walk(ROOT, 0);
    return out;
  }, [listings, expanded]);

  return {
    rows,
    expanded,
    truncated: Boolean(listings[ROOT]?.truncated),
    error,
    loading: !listings[ROOT] && !error && Boolean(workspacePath),
    refresh,
    expand,
    collapse,
  };
}
