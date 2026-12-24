import { useEffect, useState } from "react";
import type { DirEntryDto } from "@orch/api-client";
import { listWorkspaceFiles } from "../../../lib/files";
import { errorMessage } from "../../../lib/transport";

const SEARCH_LIMIT = 200;

export function useFileSearch(query: string) {
  const text = query.trim();
  const [state, setState] = useState<{
    forText: string;
    hits: DirEntryDto[];
    error: string | null;
  }>({ forText: "", hits: [], error: null });

  useEffect(() => {
    if (!text) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const result = await listWorkspaceFiles(text, SEARCH_LIMIT);
        if (!cancelled) setState({ forText: text, hits: result, error: null });
      } catch (e) {
        if (!cancelled) setState({ forText: text, hits: [], error: errorMessage(e) });
      }
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text]);

  if (!text) {
    return { active: false, hits: [] as DirEntryDto[], searching: false, error: null };
  }
  const settled = state.forText === text;
  return {
    active: true,
    hits: settled ? state.hits : [],
    searching: !settled,
    error: settled ? state.error : null,
  };
}
