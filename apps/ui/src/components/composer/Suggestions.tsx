import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import type { DirEntryDto } from "@orch/api-client";
import { basenameOfPath } from "@orch/api-client/pure";
import { getDirname, notifyOverlayChange } from "../../lib/utils";
import { FileIcon } from "../common/FileIcon";

interface SuggestionsProps {
  open: boolean;
  query: string;
  fileHits: DirEntryDto[];
  loadingFiles: boolean;
  activeIndex: number;
  onSelectFile: (path: string) => void;
  onHighlight: (index: number) => void;
}

export function Suggestions({
  open,
  query,
  fileHits,
  loadingFiles,
  activeIndex,
  onSelectFile,
  onHighlight,
}: SuggestionsProps) {
  const [visible, setVisible] = useState(open);
  const shouldRender = open || visible;

  const popRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = popRef.current;
    if (!el || !el.isConnected || !shouldRender) return;
    if (open) {
      if (!visible) setVisible(true);
      if (!el.matches(":popover-open")) el.showPopover();
    } else if (el.matches(":popover-open")) {
      el.hidePopover();
    }
    notifyOverlayChange();
  }, [open, visible, shouldRender]);

  useEffect(() => {
    const el = popRef.current;
    if (open || !visible || !el) return;
    let cancelled = false;
    void Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => {
      if (!cancelled) {
        setVisible(false);
        notifyOverlayChange();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, visible]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector("[data-highlighted]")?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  if (!shouldRender) return null;

  const empty = loadingFiles
    ? "Searching workspace…"
    : fileHits.length === 0
      ? query
        ? `No files matching "${query}"`
        : "No workspace files found"
      : null;

  return (
    <div
      ref={popRef}
      popover="manual"
      className="suggest suggest-popover"
      role="listbox"
      aria-label="Workspace file suggestions"
    >
      <div className="suggest-head">
        <span>Mention file</span>
        <span className="suggest-count">
          {loadingFiles ? "Searching…" : `${fileHits.length} ${fileHits.length === 1 ? "file" : "files"}`}
        </span>
      </div>
      <div ref={listRef} className="suggest-list">
        {empty ? (
          <div className="empty">{empty}</div>
        ) : (
          fileHits.map((file, index) => {
            const name = basenameOfPath(file.path) || file.name;
            const dir = getDirname(file.path);
            return (
              <div
                key={file.path}
                role="option"
                aria-selected={index === activeIndex}
                data-highlighted={index === activeIndex || undefined}
                className="row"
                onMouseEnter={() => onHighlight(index)}
                onMouseDown={(e: MouseEvent) => {
                  e.preventDefault();
                  onSelectFile(file.path);
                }}
              >
                <FileIcon name={name} />
                <span className="row-label">{name}</span>
                {dir !== "." && <span className="row-meta">{dir}</span>}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
