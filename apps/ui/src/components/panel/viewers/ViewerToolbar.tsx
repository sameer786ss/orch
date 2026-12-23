import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Toolbar as ToolbarPrimitive } from "radix-ui";
import { hasOpenOverlay } from "../../../lib/utils";
import { Button, type ButtonProps } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { LoadingSpinner } from "../../ui/Shimmer";
import { Tooltip } from "../../ui/Tooltip";
import { Crumbs } from "../Crumbs";

export const VIEW_PADDING = 48;

export function computeFitScale(containerWidth: number, naturalWidth: number, padding = VIEW_PADDING): number {
  if (containerWidth <= padding || naturalWidth <= 0) return 1;
  return Math.max(0.1, (containerWidth - padding) / naturalWidth);
}

export function useContainerSize(ref: RefObject<HTMLElement | null>, active = true) {
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let timer: number | undefined;
    const measure = () => {
      const width = Math.floor(el.clientWidth);
      const height = Math.floor(el.clientHeight);
      if (width > 0 && height > 0) {
        setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
      }
    };
    measure();
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 60);
    });
    observer.observe(el);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [ref, active]);

  return size;
}

export function useZoom(min: number, max: number, step: number) {
  const [zoom, setZoom] = useState(1);
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v * 100) / 100));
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
      if (hasOpenOverlay()) return;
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

export function ToolbarAction({
  label,
  children,
  ...props
}: Omit<ButtonProps, "icon" | "size"> & { label: string }) {
  return (
    <Tooltip content={label} side="bottom">
      <ToolbarPrimitive.Button asChild>
        <Button icon size="xs" aria-label={label} {...props}>
          {children}
        </Button>
      </ToolbarPrimitive.Button>
    </Tooltip>
  );
}

function ZoomControls({ zoom, zoomIn, zoomOut, reset, canZoomIn, canZoomOut }: Zoom) {
  return (
    <div className="toolbar-group" role="group" aria-label="Zoom">
      <ToolbarAction label="Zoom out" disabled={!canZoomOut} onClick={zoomOut}>
        <Icon name="minus" />
      </ToolbarAction>
      <Tooltip content="Reset zoom" side="bottom">
        <ToolbarPrimitive.Button type="button" className="toolbar-value" onClick={reset}>
          {Math.round(zoom * 100)}%
        </ToolbarPrimitive.Button>
      </Tooltip>
      <ToolbarAction label="Zoom in" disabled={!canZoomIn} onClick={zoomIn}>
        <Icon name="plus" />
      </ToolbarAction>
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
    const n = Number.parseInt(draft ?? "", 10);
    if (!Number.isNaN(n) && n >= 1 && n <= total) onGoto(n);
    setDraft(null);
  };

  return (
    <div className="toolbar-group" role="group" aria-label="Pages">
      <ToolbarAction label="Previous" disabled={page <= 1} onClick={onPrev}>
        <Icon name="chev-l" />
      </ToolbarAction>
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
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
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
      <ToolbarAction label="Next" disabled={page >= total} onClick={onNext}>
        <Icon name="chev-r" />
      </ToolbarAction>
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
        <Icon name="alert" />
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
