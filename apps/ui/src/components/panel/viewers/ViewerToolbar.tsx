import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Toolbar as ToolbarPrimitive } from "radix-ui";
import { IconButton } from "../../ui/Button";
import { Codicon } from "../../ui/Codicon";
import { useOverlayStore } from "../../ui/overlay";
import { LoadingSpinner } from "../../ui/Shimmer";
import { Tooltip } from "../../ui/Tooltip";
import { Crumbs } from "../Crumbs";

export function useZoom(min: number, max: number, step: number) {
  const [zoom, setZoom] = useState(1);
  const clamp = useCallback((v: number) => Math.min(max, Math.max(min, Math.round(v * 100) / 100)), [min, max]);
  return {
    zoom,
    zoomIn: () => setZoom((z) => clamp(z + step)),
    zoomOut: () => setZoom((z) => clamp(z - step)),
    reset: () => setZoom(1),
    canZoomIn: zoom < max,
    canZoomOut: zoom > min,
  };
}

export type Zoom = ReturnType<typeof useZoom>;

export function useArrowKeys(enabled: boolean, prev: () => void, next: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (useOverlayStore.getState().count > 0) return;
      const target = e.target as HTMLElement | null;
      if (!target || target.closest("input, textarea, select, [contenteditable], [role='toolbar']")) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        prev();
      } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        next();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, prev, next]);
}

function ZoomControls({ zoom, zoomIn, zoomOut, reset, canZoomIn, canZoomOut }: Zoom) {
  return (
    <div className="toolbar-group" role="group" aria-label="Zoom">
      <ToolbarPrimitive.Button asChild>
        <IconButton label="Zoom out" size="xs" disabled={!canZoomOut} onClick={zoomOut}>
          <Codicon name="remove" />
        </IconButton>
      </ToolbarPrimitive.Button>
      <Tooltip content="Reset zoom" side="bottom">
        <ToolbarPrimitive.Button type="button" className="toolbar-value" onClick={reset}>
          {Math.round(zoom * 100)}%
        </ToolbarPrimitive.Button>
      </Tooltip>
      <ToolbarPrimitive.Button asChild>
        <IconButton label="Zoom in" size="xs" disabled={!canZoomIn} onClick={zoomIn}>
          <Codicon name="add" />
        </IconButton>
      </ToolbarPrimitive.Button>
    </div>
  );
}

interface Pages {
  page: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  onGoto: (page: number) => void;
}

function PageControls({ page, total, onPrev, onNext, onGoto }: Pages) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const n = parseInt(draft ?? "", 10);
    if (!isNaN(n) && n >= 1 && n <= total) onGoto(n);
    setDraft(null);
  };

  return (
    <div className="toolbar-group" role="group" aria-label="Pages">
      <ToolbarPrimitive.Button asChild>
        <IconButton label="Previous" size="xs" disabled={page <= 1} onClick={onPrev}>
          <Codicon name="chevron-left" />
        </IconButton>
      </ToolbarPrimitive.Button>
      {draft === null ? (
        <Tooltip content="Go to page" side="bottom">
          <ToolbarPrimitive.Button
            type="button"
            className="toolbar-value"
            onClick={() => setDraft(String(page))}
          >
            {page} / {total}
          </ToolbarPrimitive.Button>
        </Tooltip>
      ) : (
        <input
          className="toolbar-value"
          type="number"
          min={1}
          max={total}
          value={draft}
          autoFocus
          aria-label="Go to page"
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setDraft(null);
          }}
        />
      )}
      <ToolbarPrimitive.Button asChild>
        <IconButton label="Next" size="xs" disabled={page >= total} onClick={onNext}>
          <Codicon name="chevron-right" />
        </IconButton>
      </ToolbarPrimitive.Button>
    </div>
  );
}

interface ViewerToolbarProps {
  path: string;
  meta?: ReactNode;
  zoom?: Zoom;
  pages?: Pages;
  actions?: ReactNode;
}

export function ViewerToolbar({ path, meta, zoom, pages, actions }: ViewerToolbarProps) {
  return (
    <ToolbarPrimitive.Root className="toolbar" aria-label="Viewer controls">
      <Crumbs path={path} />
      {meta && <span className="toolbar-meta">{meta}</span>}
      {pages && pages.total > 1 && <PageControls {...pages} />}
      {zoom && <ZoomControls {...zoom} />}
      {actions}
    </ToolbarPrimitive.Root>
  );
}

export function ViewerState({ loading, error, label }: { loading: boolean; error: string | null; label: string }) {
  if (error) {
    return (
      <div className="empty" role="alert">
        <Codicon name="warning" />
        <span>{error}</span>
      </div>
    );
  }
  if (!loading) return null;
  return (
    <div className="empty" role="status">
      <LoadingSpinner size={22} />
      <span>{label}</span>
    </div>
  );
}
