import { useCallback, useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.mjs?url";
import { readBinaryFile } from "../../../lib/files";
import { errorMessage } from "../../../lib/transport";
import { ViewerState, ViewerToolbar, useArrowKeys, useZoom } from "./ViewerToolbar";

if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

const VIEW_PADDING = 48;

type RenderTask = ReturnType<pdfjs.PDFPageProxy["render"]>;

function quietly(fn: () => unknown) {
  try {
    void fn();
  } catch {
    return;
  }
}

export function PdfViewer({ path, active }: { path: string; active: boolean }) {
  const viewRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<pdfjs.PDFDocumentProxy | null>(null);
  const renderRef = useRef<RenderTask | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const zoom = useZoom(0.25, 4, 0.15);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    let timer: number | undefined;
    const commit = () => {
      const width = Math.floor(view.clientWidth);
      if (width > 0) setViewportWidth((prev) => (prev === width ? prev : width));
    };
    commit();
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(commit, 60);
    });
    observer.observe(view);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let task: pdfjs.PDFDocumentLoadingTask | null = null;
    setLoading(true);
    setError(null);
    setPage(1);
    setPages(0);

    readBinaryFile(path)
      .then(async (buffer) => {
        if (cancelled) return;
        task = pdfjs.getDocument({ data: buffer });
        const doc = await task.promise;
        if (cancelled) return;
        docRef.current = doc;
        setPages(doc.numPages);
        setLoading(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(errorMessage(e));
        setLoading(false);
      });

    return () => {
      cancelled = true;
      const render = renderRef.current;
      const doc = docRef.current;
      if (render) quietly(() => render.cancel());
      if (doc) quietly(() => doc.cleanup());
      if (task) quietly(() => task?.destroy());
      renderRef.current = null;
      docRef.current = null;
    };
  }, [path]);

  const render = useCallback(async (pageNumber: number, zoomScale: number, containerWidth: number) => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas) return;
    const previous = renderRef.current;
    if (previous) quietly(() => previous.cancel());
    try {
      const pdfPage = await doc.getPage(pageNumber);
      const ratio = window.devicePixelRatio || 1;
      const base = pdfPage.getViewport({ scale: 1 });
      const fitScale =
        containerWidth > VIEW_PADDING && base.width > 0
          ? Math.min(1, Math.max(0.25, (containerWidth - VIEW_PADDING) / base.width))
          : 1;
      const scale = fitScale * zoomScale;
      const viewport = pdfPage.getViewport({ scale: scale * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(base.width * scale)}px`;
      canvas.style.height = `${Math.floor(base.height * scale)}px`;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const task = pdfPage.render({ canvasContext: ctx, canvas, viewport });
      renderRef.current = task;
      await task.promise;
    } catch (e) {
      if ((e as Error)?.name !== "RenderingCancelledException") setError(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    if (!loading && !error && pages > 0) void render(page, zoom.zoom, viewportWidth);
  }, [loading, error, pages, page, zoom.zoom, viewportWidth, render]);

  const prev = useCallback(() => setPage((p) => Math.max(1, p - 1)), []);
  const next = useCallback(() => setPage((p) => (pages ? Math.min(pages, p + 1) : 1)), [pages]);
  useArrowKeys(active, prev, next);

  const ready = !loading && !error;

  useEffect(() => {
    if (!ready) return;
    const view = viewRef.current;
    if (view && view.clientWidth > 0) setViewportWidth(Math.floor(view.clientWidth));
  }, [ready, active]);

  return (
    <>
      <ViewerToolbar
        path={path}
        meta={pages > 0 ? `${pages} page${pages === 1 ? "" : "s"}` : undefined}
        zoom={ready ? zoom : undefined}
        pages={ready ? { page, total: pages, onPrev: prev, onNext: next, onGoto: setPage } : undefined}
      />
      <ViewerState loading={loading} error={error} label="Loading PDF…" />
      <div ref={viewRef} className="canvas-view" data-align="center" hidden={!ready}>
        <canvas ref={canvasRef} aria-label={`Page ${page} of ${pages}`} />
      </div>
    </>
  );
}
