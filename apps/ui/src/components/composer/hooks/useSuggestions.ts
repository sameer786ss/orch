import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";
import { useDebouncedCallback } from "use-debounce";
import type { DirEntryDto } from "@orch/api-client";
import { listWorkspaceFiles } from "../../../lib/files";

interface MentionToken {
  query: string;
  from: number;
  to: number;
}

export function useSuggestions({
  onInsertMention,
}: {
  onInsertMention: (filePath: string) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [fileHits, setFileHits] = useState<DirEntryDto[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [highlighted, setHighlighted] = useState(0);

  const searchSeqRef = useRef(0);
  const tokenRangeRef = useRef<{ from: number; to: number } | null>(null);

  const searchFiles = useDebouncedCallback(async (text: string) => {
    const seq = ++searchSeqRef.current;
    setLoadingFiles(true);
    try {
      const hits = await listWorkspaceFiles(text, 100);
      if (seq === searchSeqRef.current) setFileHits(hits);
    } catch {
      if (seq === searchSeqRef.current) setFileHits([]);
    } finally {
      if (seq === searchSeqRef.current) {
        setLoadingFiles(false);
        setHighlighted(0);
      }
    }
  }, 120);

  useEffect(() => {
    if (!isOpen) {
      searchFiles.cancel();
      searchSeqRef.current += 1;
      return;
    }
    void searchFiles(query);
  }, [isOpen, query, searchFiles]);

  const close = useCallback(() => {
    searchFiles.cancel();
    searchSeqRef.current += 1;
    setIsOpen(false);
    setQuery("");
    setFileHits([]);
    setLoadingFiles(false);
    setHighlighted(0);
    tokenRangeRef.current = null;
  }, [searchFiles]);

  const detectActiveMention = useCallback((ed: Editor): MentionToken | null => {
    const { state } = ed;
    const { from } = state.selection;
    const blockStart = state.selection.$from.start();
    const textBefore = state.doc.textBetween(blockStart, from, "\n", "\0");

    const atMatch = /(^|\s)@([^\s]*)$/.exec(textBefore);
    if (!atMatch) return null;

    const queryStr = atMatch[2];
    const matchLength = queryStr.length + 1;
    return {
      query: queryStr,
      from: from - matchLength,
      to: from,
    };
  }, []);

  const checkToken = useCallback(
    (ed: Editor) => {
      const token = detectActiveMention(ed);
      if (token) {
        setIsOpen((prev) => (prev ? prev : true));
        setQuery((prev) => (prev === token.query ? prev : token.query));
        tokenRangeRef.current = { from: token.from, to: token.to };
      } else {
        setIsOpen((prev) => (prev ? false : prev));
        setQuery((prev) => (prev === "" ? prev : ""));
        tokenRangeRef.current = null;
      }
    },
    [detectActiveMention],
  );

  const activeIndex = fileHits.length === 0 ? 0 : Math.min(highlighted, fileHits.length - 1);

  const stateRef = useRef({ fileHits, activeIndex, isOpen, close, onInsertMention });
  useLayoutEffect(() => {
    stateRef.current = { fileHits, activeIndex, isOpen, close, onInsertMention };
  });

  const handleKeyDown = useCallback((event: React.KeyboardEvent | KeyboardEvent): boolean => {
    const current = stateRef.current;
    if (!current.isOpen) return false;

    if (event.key === "Escape") {
      event.preventDefault();
      current.close();
      return true;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted((h) => (current.fileHits.length === 0 ? 0 : (h + 1) % current.fileHits.length));
      return true;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((h) =>
        current.fileHits.length === 0 ? 0 : (h - 1 + current.fileHits.length) % current.fileHits.length,
      );
      return true;
    }

    if (event.key === "Enter" || event.key === "Tab") {
      if (current.fileHits.length > 0) {
        event.preventDefault();
        const hit = current.fileHits[Math.min(current.activeIndex, current.fileHits.length - 1)];
        current.onInsertMention(hit.path);
        return true;
      }
    }

    return false;
  }, []);

  return {
    isOpen,
    query,
    fileHits,
    loadingFiles,
    activeIndex,
    tokenRangeRef,
    setHighlighted,
    checkToken,
    handleKeyDown,
    close,
  };
}
