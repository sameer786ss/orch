import { useCallback, useEffect, useRef, useState } from "react";
import { PPTXViewer } from "pptxviewjs";
import { readBinaryFile } from "../../../lib/files";
import { errorMessage } from "../../../lib/transport";
import { VIEW_PADDING, ViewerState, ViewerToolbar, useArrowKeys, useContainerSize, useZoom } from "./ViewerToolbar";

const DEFAULT_ASPECT = 9 / 16;
const MAX_BASE_WIDTH = 1120;

interface SlideSize {
  cx?: number;
  cy?: number;
}

function resolveAspect(viewer: PPTXViewer): number {
  const presentation = (viewer as unknown as { presentation?: { slideSize?: SlideSize } }).presentation;
  const cx = presentation?.slideSize?.cx;
  const cy = presentation?.slideSize?.cy;
  if (typeof cx === "number" && typeof cy === "number" && cx > 0 && cy > 0) {
    const ratio = cy / cx;
    if (ratio > 0.2 && ratio < 4) return ratio;
  }
  return DEFAULT_ASPECT;
}

function computeLogicalSize(viewport: { width: number; height: number }, aspect: number, zoom: number) {
  const availW = viewport.width > VIEW_PADDING ? viewport.width - VIEW_PADDING : 800;
  const availH = viewport.height > VIEW_PADDING ? viewport.height - VIEW_PADDING : 540;
  const fitW = Math.max(120, Math.min(MAX_BASE_WIDTH, availW, availH / aspect));
  const width = Math.min(Math.max(120, availW), Math.max(120, Math.round(fitW * zoom)));
  const height = Math.max(68, Math.round(width * aspect));
  return { width, height };
}

function sizeCanvas(canvas: HTMLCanvasElement, viewport: { width: number; height: number }, aspect: number, zoom: number) {
  const ratio = window.devicePixelRatio || 1;
  const { width, height } = computeLogicalSize(viewport, aspect, zoom);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
}

type Task = (viewer: PPTXViewer, canvas: HTMLCanvasElement) => Promise<void>;

export function PptxViewer({ path, active }: { path: string; active: boolean }) {
  const viewRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewerRef = useRef<PPTXViewer | null>(null);
  const aspectRef = useRef(DEFAULT_ASPECT);
  const viewportRef = useRef({ width: 0, height: 0 });
  const zoomRef = useRef(1);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const readyRef = useRef(false);
  const pathGenRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [slide, setSlide] = useState(0);
  const [count, setCount] = useState(0);
  const zoom = useZoom(0.4, 3, 0.15);
  const ready = !loading && !error;
  const viewport = useContainerSize(viewRef, ready && active);

  useEffect(() => {
    zoomRef.current = zoom.zoom;
    viewportRef.current = viewport;
  }, [zoom.zoom, viewport]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    pathGenRef.current += 1;
    aspectRef.current = DEFAULT_ASPECT;
    setLoading(true);
    setError(null);
    setSlide(0);
    setCount(0);

    sizeCanvas(canvas, viewportRef.current, DEFAULT_ASPECT, 1);
    const viewer = new PPTXViewer({ canvas, slideSizeMode: "fit" });
    viewerRef.current = viewer;

    readBinaryFile(path)
      .then(async (buffer) => {
        if (cancelled) return;
        await viewer.loadFile(buffer);
        if (cancelled) return;
        aspectRef.current = resolveAspect(viewer);
        const view = viewRef.current;
        if (view && view.clientWidth > 0 && view.clientHeight > 0) {
          viewportRef.current = { width: Math.floor(view.clientWidth), height: Math.floor(view.clientHeight) };
        }
        sizeCanvas(canvas, viewportRef.current, aspectRef.current, zoomRef.current);
        await viewer.render(canvas);
        if (cancelled) return;
        setCount(viewer.getSlideCount());
        setSlide(viewer.getCurrentSlideIndex());
        readyRef.current = true;
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(errorMessage(e));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      pathGenRef.current += 1;
      readyRef.current = false;
      viewerRef.current = null;
      viewer.destroy();
    };
  }, [path]);

  const enqueue = useCallback((task: Task) => {
    const gen = pathGenRef.current;
    queue.current = queue.current
      .then(async () => {
        if (gen !== pathGenRef.current) return;
        const viewer = viewerRef.current;
        const canvas = canvasRef.current;
        if (viewer && canvas) await task(viewer, canvas);
      })
      .catch((e) => {
        if (gen === pathGenRef.current) setError(errorMessage(e));
      });
  }, []);

  useEffect(() => {
    if (!readyRef.current) return;
    enqueue(async (viewer, canvas) => {
      sizeCanvas(canvas, viewport, aspectRef.current, zoom.zoom);
      await viewer.render(canvas);
    });
  }, [zoom.zoom, viewport, enqueue]);

  const goTo = useCallback(
    (index: number) =>
      enqueue(async (viewer, canvas) => {
        sizeCanvas(canvas, viewportRef.current, aspectRef.current, zoomRef.current);
        await viewer.goToSlide(index, canvas);
        setSlide(viewer.getCurrentSlideIndex());
      }),
    [enqueue],
  );
  const prev = () => slide > 0 && goTo(slide - 1);
  const next = () => slide < count - 1 && goTo(slide + 1);
  useArrowKeys(active && !loading, prev, next);

  return (
    <>
      <ViewerToolbar
        path={path}
        meta={count > 0 ? `${count} slide${count === 1 ? "" : "s"}` : undefined}
        zoom={ready ? zoom : undefined}
        pages={ready ? { page: slide + 1, total: count, onPrev: prev, onNext: next, onGoto: (n) => goTo(n - 1) } : undefined}
      />
      <ViewerState loading={loading} error={error} label="Loading presentation…" />
      <div ref={viewRef} className="canvas-view" data-align="center" hidden={!ready}>
        <canvas ref={canvasRef} aria-label={`Slide ${slide + 1} of ${count}`} />
      </div>
    </>
  );
}
