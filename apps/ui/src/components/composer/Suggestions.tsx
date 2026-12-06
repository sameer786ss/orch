import { useEffect, useRef, type MouseEvent, type RefObject } from "react";
import { Popover as PopoverPrimitive } from "radix-ui";
import type { CloudFileEntry } from "@orch/api-client";
import { getBasename, getDirname } from "../../lib/utils";
import { FileIcon } from "../common/FileIcon";
import type { CommandItem, Trigger } from "./types";

interface SuggestionsProps {
  anchorRef: RefObject<HTMLDivElement | null>;
  trigger: Trigger;
  query: string;
  fileHits: CloudFileEntry[];
  commandHits: CommandItem[];
  loadingFiles: boolean;
  activeIndex: number;
  onSelectFile: (path: string) => void;
  onSelectCommand: (command: CommandItem) => void;
  onHighlight: (index: number) => void;
}

export function Suggestions({
  anchorRef,
  trigger,
  query,
  fileHits,
  commandHits,
  loadingFiles,
  activeIndex,
  onSelectFile,
  onSelectCommand,
  onHighlight,
}: SuggestionsProps) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.querySelector("[data-highlighted]")?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, trigger]);

  if (!trigger) return null;

  const empty =
    trigger === "@"
      ? loadingFiles
        ? "Searching workspace…"
        : fileHits.length === 0
          ? query
            ? `No files matching "${query}"`
            : "No workspace files found"
          : null
      : commandHits.length === 0
        ? "No matching actions"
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
    <PopoverPrimitive.Root open>
      <PopoverPrimitive.Anchor virtualRef={anchorRef as RefObject<{ getBoundingClientRect: () => DOMRect }>} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={listRef}
          className="suggest"
          role="listbox"
          aria-label="Suggestions"
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {empty ? (
            <div className="empty">{empty}</div>
          ) : trigger === "@" ? (
            fileHits.map((file, index) => {
              const name = getBasename(file.path) || file.name;
              const dir = getDirname(file.path);
              return (
                <div key={file.path} {...item(index, () => onSelectFile(file.path))}>
                  <FileIcon name={name} />
                  <span className="row-label">{name}</span>
                  {dir !== "." && <span className="row-meta">{dir}</span>}
                </div>
              );
            })
          ) : (
            commandHits.map((command, index) => (
              <div key={command.key} {...item(index, () => onSelectCommand(command))}>
                <span className="suggest-key">/{command.key}</span>
                <span className="row-label">{command.label}</span>
                <span className="row-meta">{command.hint}</span>
              </div>
            ))
          )}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
