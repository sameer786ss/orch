import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent } from "react";
import { basenameOfPath } from "@orch/protocol";
import { Command } from "cmdk";
import { create } from "zustand";
import { activeTabId, useArtifactsStore } from "../../lib/artifacts";
import { useAuthStore } from "../../lib/auth";
import { runtime } from "../../lib/runtime";
import { threadTone, useChatStore } from "../../lib/store";
import { getDirname } from "../../lib/utils";
import { useThreadsQuery } from "../../lib/workspaces";
import { FileIcon } from "../common/FileIcon";
import { useFileSearch } from "../panel/hooks/useFileSearch";
import { ROOT, useFileTree } from "../panel/hooks/useFileTree";
import { Dialog } from "../ui/Dialog";
import { Icon, type IconName } from "../ui/Icon";
import { useOverlayStore } from "../ui/overlay";
import { LoadingSpinner, Orbit } from "../ui/Shimmer";
import { useSettings } from "./SettingsDialog";
import { showChat, useShell, type Density } from "./shellStore";

export const MOD = runtime.isMac ? "⌘" : "Ctrl+";

type Mode = "all" | "files";

export const usePalette = create<{ open: boolean; mode: Mode; show: (mode: Mode) => void; setOpen: (open: boolean) => void }>((set) => ({
  open: false,
  mode: "all",
  show: (mode) => set({ open: true, mode }),
  setOpen: (open) => set({ open }),
}));

function usePaletteShortcuts() {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((key !== "k" && key !== "p") || e.altKey || e.shiftKey || !(runtime.isMac ? e.metaKey : e.ctrlKey)) return;
      const { open, mode, show, setOpen } = usePalette.getState();
      if (!open && useOverlayStore.getState().count > 0) return;
      e.preventDefault();
      const next: Mode = key === "p" ? "files" : "all";
      if (open && mode === next) setOpen(false);
      else show(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

function Search({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <div className="palette-search">
      <Icon name="search" />
      <Command.Input className="palette-input" value={value} onValueChange={onChange} placeholder={placeholder} spellCheck={false} autoFocus />
      <kbd>Esc</kbd>
    </div>
  );
}

function Foot({ count }: { count?: number }) {
  return (
    <div className="palette-foot">
      <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
      <span><kbd>↵</kbd> open</span>
      <span><kbd>{MOD}P</kbd> files</span>
      {count !== undefined && <span className="grow palette-count">{count} {count === 1 ? "item" : "items"}</span>}
    </div>
  );
}

interface Action {
  id: string;
  icon: IconName;
  label: string;
  hint?: string;
  keep?: boolean;
  run: () => void;
}

const DENSITIES: Density[] = ["summary", "normal", "verbose"];
const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function AllBody({ onDone }: { onDone: () => void }) {
  const [query, setQuery] = useState("");
  const { data: threads = [] } = useThreadsQuery();
  const search = useFileSearch(query);
  const theme = useShell((s) => s.theme);
  const q = query.trim().toLowerCase();

  const actions: Action[] = [
    { id: "new", icon: "plus", label: "New thread", run: () => { useChatStore.getState().newChat(); showChat(); } },
    { id: "files", icon: "files", label: "Browse workspace files", hint: `${MOD}P`, keep: true, run: () => usePalette.getState().show("files") },
    { id: "integrations", icon: "blocks", label: "Go to Integrations", run: () => useShell.getState().setView("integrations") },
    { id: "terminal", icon: "terminal", label: "New terminal", run: () => { useArtifactsStore.getState().openTerminal(); showChat(); } },
    { id: "bench", icon: "panel", label: "Toggle workbench", run: () => { const a = useArtifactsStore.getState(); a.setPanelOpen(!a.panelOpen); } },
    { id: "sidebar", icon: "sidebar", label: "Toggle sidebar", run: () => useShell.getState().toggleSidebar() },
    { id: "theme", icon: "sun", label: theme === "dark" ? "Switch to light theme" : "Switch to dark theme", run: () => useShell.getState().setTheme(theme === "dark" ? "light" : "dark") },
    ...DENSITIES.map((d): Action => ({ id: `density-${d}`, icon: "plan", label: `Transcript detail: ${titleCase(d)}`, run: () => useShell.getState().setDensity(d) })),
    { id: "settings", icon: "sliders", label: "Settings", run: () => useSettings.getState().show("account") },
    { id: "signout", icon: "signout", label: "Sign out", run: () => void useAuthStore.getState().signOut() },
  ];
  const matchedThreads = threads.filter((t) => !q || `${t.title} ${t.workspaceLabel}`.toLowerCase().includes(q)).slice(0, q ? 12 : 6);
  const matchedActions = actions.filter((a) => !q || a.label.toLowerCase().includes(q));
  const files = q ? search.hits.slice(0, 8) : [];
  const run = (a: Pick<Action, "run" | "keep">) => {
    a.run();
    if (!a.keep) onDone();
  };

  return (
    <Command className="palette-cmd" label="Command palette" shouldFilter={false} loop>
      <Search value={query} onChange={setQuery} placeholder="Search threads, files and commands…" />
      <Command.List className="palette-list">
        <Command.Empty className="empty">{search.searching ? <LoadingSpinner size={20} /> : `Nothing matches “${query.trim()}”`}</Command.Empty>
        {matchedThreads.length > 0 && (
          <Command.Group heading="Threads">
            {matchedThreads.map((t) => {
              const tone = threadTone(t);
              return (
                <Command.Item key={t.id} value={`thread:${t.id}`} className="row" onSelect={() => run({ run: () => { void useChatStore.getState().selectThread(t.id); showChat(); } })}>
                  {tone ? <span className="glyph" data-tone={tone}>{tone === "run" && <Orbit />}</span> : <Icon name="comment" />}
                  <span className="row-label">{t.title || "New conversation"}</span>
                  <span className="row-meta">{t.workspaceLabel}</span>
                </Command.Item>
              );
            })}
          </Command.Group>
        )}
        {files.length > 0 && (
          <Command.Group heading="Files">
            {files.map((hit) => {
              const dir = getDirname(hit.path);
              return (
                <Command.Item key={hit.path} value={`file:${hit.path}`} className="row" onSelect={() => run({ run: () => { useArtifactsStore.getState().openFile(hit.path); showChat(); } })}>
                  <FileIcon name={basenameOfPath(hit.path) || hit.name} />
                  <span className="row-label">{basenameOfPath(hit.path) || hit.name}</span>
                  {dir !== "." && <span className="row-meta">{dir}</span>}
                </Command.Item>
              );
            })}
          </Command.Group>
        )}
        {matchedActions.length > 0 && (
          <Command.Group heading="Commands">
            {matchedActions.map((a) => (
              <Command.Item key={a.id} value={`action:${a.id}`} className="row" onSelect={() => run(a)}>
                <Icon name={a.icon} />
                <span className="row-label">{a.label}</span>
                {a.hint && <kbd>{a.hint}</kbd>}
              </Command.Item>
            ))}
          </Command.Group>
        )}
      </Command.List>
      <Foot />
    </Command>
  );
}

interface FileItem {
  path: string;
  name: string;
  isDir: boolean;
  depth: number;
  parent: string;
  dir?: string;
}

function FilesBody({ onDone }: { onDone: () => void }) {
  const openFile = useArtifactsStore((s) => s.openFile);
  const activePath = useArtifactsStore((s) => s.tabs.find((t) => t.id === activeTabId(s))?.path);
  const [query, setQuery] = useState("");
  const [value, setValue] = useState("");
  const tree = useFileTree();
  const search = useFileSearch(query);

  const items = useMemo<FileItem[]>(() => {
    if (search.active) {
      return search.hits.map((hit) => ({ path: hit.path, name: basenameOfPath(hit.path) || hit.name, isDir: false, depth: 0, parent: ROOT, dir: getDirname(hit.path) }));
    }
    return tree.rows.map(({ entry, depth, parent }) => ({ path: entry.path, name: entry.name, isDir: entry.isDir, depth, parent }));
  }, [search.active, search.hits, tree.rows]);

  const busy = search.active ? search.searching && items.length === 0 : tree.loading;
  const message = busy ? null : search.active ? (search.error ?? (items.length ? null : "No matching files")) : (tree.error ?? (items.length ? null : "This workspace is empty"));

  useEffect(() => {
    if (items.length === 0) {
      if (value !== "") setValue("");
      return;
    }
    const lower = value.toLowerCase();
    if (!items.some((item) => item.path.toLowerCase() === lower)) {
      setValue(!search.active && activePath && items.some((item) => item.path === activePath) ? activePath : items[0]!.path);
    }
  }, [items, value, search.active, activePath]);

  const activate = (item: FileItem) => {
    if (item.isDir) {
      if (tree.expanded.has(item.path)) tree.collapse(item.path);
      else void tree.expand(item.path);
      return;
    }
    openFile(item.path);
    showChat();
    onDone();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (search.active) return;
    const lower = value.toLowerCase();
    const index = items.findIndex((item) => item.path.toLowerCase() === lower);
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
    <Command className="palette-cmd" label="Files" shouldFilter={false} vimBindings={false} loop value={value} onValueChange={setValue} onKeyDown={onKeyDown}>
      <Search value={query} onChange={setQuery} placeholder="Search files by name or path…" />
      <Command.List className="palette-list tree">
        {busy && (
          <div className="empty">
            <LoadingSpinner size={20} label="Searching workspace files" />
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
              {!search.active && (item.isDir ? <Icon name="chev-r" className="tree-chevron" data-open={isOpen || undefined} /> : <span className="tree-spacer" />)}
              <FileIcon name={item.name} folder={item.isDir} />
              <span className="row-label">{item.name}</span>
              {item.dir && item.dir !== "." && <span className="row-meta">{item.dir}</span>}
            </Command.Item>
          );
        })}
      </Command.List>
      {!search.active && tree.truncated ? <div className="palette-foot">Some folders are too large to list in full.</div> : <Foot count={items.length} />}
    </Command>
  );
}

export function CommandPalette() {
  const open = usePalette((s) => s.open);
  const mode = usePalette((s) => s.mode);
  const setOpen = usePalette((s) => s.setOpen);
  usePaletteShortcuts();
  const done = () => setOpen(false);
  return (
    <Dialog open={open} onOpenChange={setOpen} title={mode === "files" ? "Workspace files" : "Command palette"} bare className="palette" onOpenAutoFocus={(e) => e.preventDefault()}>
      {mode === "files" ? <FilesBody key="files" onDone={done} /> : <AllBody key="all" onDone={done} />}
    </Dialog>
  );
}
