import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { basenameOfPath } from "@orch/protocol";
import { Command } from "cmdk";
import { create } from "zustand";
import { activeTabId, useArtifactsStore } from "../../lib/artifacts";
import { runtime } from "../../lib/runtime";
import { getDirname } from "../../lib/utils";
import { FinderLogo } from "../common/BrandIcons";
import { FileIcon } from "../common/FileIcon";
import { useShell } from "../shell/shellStore";
import { IconButton } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { LoadingSpinner } from "../ui/Shimmer";
import { Dialog } from "../ui/Dialog";
import { useOverlayStore } from "../ui/overlay";
import { useFileSearch } from "./hooks/useFileSearch";
import { ROOT, useFileTree } from "./hooks/useFileTree";

export const useFileFinder = create<{ open: boolean; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

interface FinderItem {
  path: string;
  name: string;
  isDir: boolean;
  depth: number;
  parent: string;
  dir?: string;
}

function useFinderShortcut() {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || e.altKey || e.shiftKey) return;
      if (!(runtime.isMac ? e.metaKey : e.ctrlKey)) return;
      e.preventDefault();
      const { open, setOpen } = useFileFinder.getState();
      if (!open && useOverlayStore.getState().count > 0) return;
      setOpen(!open);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function FinderBody({ onDone }: { onDone: () => void }) {
  const openFile = useArtifactsStore((s) => s.openFile);
  const activePath = useArtifactsStore((s) => s.tabs.find((t) => t.id === activeTabId(s))?.path);
  const setView = useShell((s) => s.setView);
  const [query, setQuery] = useState("");
  const [value, setValue] = useState("");
  const tree = useFileTree();
  const search = useFileSearch(query);

  const items = useMemo<FinderItem[]>(() => {
    if (search.active) {
      return search.hits.map((hit) => ({
        path: hit.path,
        name: basenameOfPath(hit.path) || hit.name,
        isDir: false,
        depth: 0,
        parent: ROOT,
        dir: getDirname(hit.path),
      }));
    }
    return tree.rows.map(({ entry, depth, parent }) => ({
      path: entry.path,
      name: entry.name,
      isDir: entry.isDir,
      depth,
      parent,
    }));
  }, [search.active, search.hits, tree.rows]);

  const busy = search.active ? search.searching && items.length === 0 : tree.loading;
  const message = busy
    ? null
    : search.active
      ? (search.error ?? (items.length ? null : "No matching files"))
      : (tree.error ?? (items.length ? null : "This workspace is empty"));

  useEffect(() => {
    if (items.length === 0) {
      if (value !== "") setValue("");
      return;
    }
    const valLower = value.toLowerCase();
    if (!items.some((item) => item.path.toLowerCase() === valLower)) {
      const preferred =
        !search.active && activePath && items.some((item) => item.path === activePath)
          ? activePath
          : items[0].path;
      setValue(preferred);
    }
  }, [items, value, search.active, activePath]);

  const activate = (item: FinderItem) => {
    if (item.isDir) {
      if (tree.expanded.has(item.path)) tree.collapse(item.path);
      else void tree.expand(item.path);
      return;
    }
    openFile(item.path);
    setView("chat");
    onDone();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (search.active) return;
    const valLower = value.toLowerCase();
    const index = items.findIndex((item) => item.path.toLowerCase() === valLower);
    const item = items[index];
    if (!item) return;
    const isOpen = item.isDir && tree.expanded.has(item.path);
    const next = items[index + 1];
    if (event.key === "ArrowRight" && item.isDir && !isOpen) void tree.expand(item.path);
    else if (event.key === "ArrowRight" && isOpen && next?.parent === item.path) setValue(next.path);
    else if (event.key === "ArrowLeft" && isOpen) tree.collapse(item.path);
    else if (event.key === "ArrowLeft" && item.parent !== ROOT) setValue(item.parent);
    else return;
    event.preventDefault();
  };

  return (
    <Command
      className="finder-cmd"
      label="Files"
      shouldFilter={false}
      vimBindings={false}
      loop
      value={value}
      onValueChange={setValue}
      onKeyDown={onKeyDown}
    >
      <div className="finder-search">
        <Codicon name="search" className="finder-search-icon" />
        <Command.Input
          className="finder-input"
          value={query}
          onValueChange={setQuery}
          placeholder="Search files by name or path…"
          spellCheck={false}
          autoFocus
        />
        {query && (
          <IconButton label="Clear search" size="xs" onClick={() => setQuery("")}>
            <Codicon name="close" />
          </IconButton>
        )}
      </div>
      <Command.List className="tree">
        {busy && (
          <div className="empty">
            <LoadingSpinner size={22} label="Searching workspace files" />
          </div>
        )}
        {message && <div className="empty">{message}</div>}
        {items.map((item) => {
          const isOpen = item.isDir && tree.expanded.has(item.path);
          return (
            <Command.Item
              key={item.path}
              value={item.path}
              className="row"
              data-current={(!item.isDir && item.path === activePath) || undefined}
              style={{ "--depth": item.depth } as CSSProperties}
              onSelect={() => activate(item)}
            >
              {!search.active &&
                (item.isDir ? (
                  <Codicon name="chevron-right" className="tree-chevron chevron" data-open={isOpen || undefined} />
                ) : (
                  <span className="tree-spacer" />
                ))}
              <FileIcon name={item.name} folder={item.isDir} />
              <span className="row-label">{item.name}</span>
              {item.dir && item.dir !== "." && <span className="row-meta">{item.dir}</span>}
            </Command.Item>
          );
        })}
      </Command.List>
      <div className="foot finder-foot">
        {!search.active && tree.truncated ? (
          <span>Some folders are too large to list in full.</span>
        ) : (
          <span className="finder-keys">
            <span><kbd>↑↓</kbd> navigate</span>
            <span>·</span>
            <span><kbd>↵</kbd> open</span>
            <span>·</span>
            <span><kbd>Esc</kbd> close</span>
          </span>
        )}
        <span className="grow" />
        <span className="finder-count">{items.length} {items.length === 1 ? "item" : "items"}</span>
      </div>
    </Command>
  );
}

export function FileFinder() {
  const open = useFileFinder((s) => s.open);
  const setOpen = useFileFinder((s) => s.setOpen);
  useFinderShortcut();

  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Workspace files"
      iconNode={<FinderLogo />}
      className="finder"
      onOpenAutoFocus={(e) => e.preventDefault()}
    >
      <FinderBody onDone={() => setOpen(false)} />
    </Dialog>
  );
}
