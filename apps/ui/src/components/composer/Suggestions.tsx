import { useEffect, useRef, type MouseEvent, type RefObject } from "react";
import { basenameOfPath } from "@orch/protocol";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Popover as PopoverPrimitive } from "radix-ui";
import type { DirEntryDto } from "@orch/api-client";
import { MOTION_FAST } from "../../lib/motion";
import { getDirname } from "../../lib/utils";
import { FileIcon } from "../common/FileIcon";

interface SuggestionsProps {
  anchorRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  query: string;
  fileHits: DirEntryDto[];
  loadingFiles: boolean;
  activeIndex: number;
  onSelectFile: (path: string) => void;
  onHighlight: (index: number) => void;
}

export function Suggestions({
  anchorRef,
  open,
  query,
  fileHits,
  loadingFiles,
  activeIndex,
  onSelectFile,
  onHighlight,
}: SuggestionsProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector("[data-highlighted]")?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const empty = loadingFiles
    ? "Searching workspace…"
    : fileHits.length === 0
      ? query
        ? `No files matching "${query}"`
        : "No workspace files found"
      : null;

  const item = (index: number, onSelect: () => void) => ({
    role: "option" as const,
    "aria-selected": index === activeIndex,
    "data-highlighted": index === activeIndex || undefined,
    className: "row",
    onMouseEnter: () => onHighlight(index),
    onMouseDown: (e: MouseEvent) => {
      e.preventDefault();
      onSelect();
    },
  });

  return (
    <PopoverPrimitive.Root open={open}>
      <PopoverPrimitive.Anchor virtualRef={anchorRef as RefObject<{ getBoundingClientRect: () => DOMRect }>} />
      <AnimatePresence>
        {open && (
          <PopoverPrimitive.Portal key="suggest-portal" forceMount>
            <PopoverPrimitive.Content
              forceMount
              className="suggest-anchor"
              side="top"
              align="start"
              sideOffset={8}
              collisionPadding={10}
              onOpenAutoFocus={(e) => e.preventDefault()}
              onCloseAutoFocus={(e) => e.preventDefault()}
            >
              <m.div
                ref={listRef}
                className="suggest"
                role="listbox"
                aria-label="Workspace file suggestions"
                initial={{ opacity: 0, y: 6, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 4, scale: 0.985 }}
                transition={MOTION_FAST}
              >
                <div className="suggest-head">
                  <span>Mention file</span>
                  <span className="suggest-count">
                    {loadingFiles ? "Searching…" : `${fileHits.length} ${fileHits.length === 1 ? "file" : "files"}`}
                  </span>
                </div>
                <div className="suggest-list">
                  {empty ? (
                    <div className="empty">{empty}</div>
                  ) : (
                    fileHits.map((file, index) => {
                      const name = basenameOfPath(file.path) || file.name;
                      const dir = getDirname(file.path);
                      return (
                        <div key={file.path} {...item(index, () => onSelectFile(file.path))}>
                          <FileIcon name={name} />
                          <span className="row-label">{name}</span>
                          {dir !== "." && <span className="row-meta">{dir}</span>}
                        </div>
                      );
                    })
                  )}
                </div>
              </m.div>
            </PopoverPrimitive.Content>
          </PopoverPrimitive.Portal>
        )}
      </AnimatePresence>
    </PopoverPrimitive.Root>
  );
}
