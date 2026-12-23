import { useCallback, useEffect, useRef, useState } from "react";
import * as pdfjs from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.mjs?url";
import { readBinaryFile } from "../../../lib/files";
import { errorMessage } from "../../../lib/transport";
import { ViewerState, ViewerToolbar, computeFitScale, useArrowKeys, useContainerSize, useZoom } from "./ViewerToolbar";

if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

type RenderTask = ReturnType<pdfjs.PDFPageProxy["render"]>;

export function PdfViewer({ path, active }: { path: string; active: boolean }) {
  const viewRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<pdfjs.PDFDocumentProxy | null>(null);
  const renderRef = useRef<RenderTask | null>(null);
  const renderGenRef = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const zoom = useZoom(0.25, 4, 0.15);
  const ready = !loading && !error;
  const { width: viewportWidth } = useContainerSize(viewRef, ready && active);

  useEffect(() => {
    let cancelled = false;
    let task: pdfjs.PDFDocumentLoadingTask | null = null;
    renderGenRef.current += 1;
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
      renderGenRef.current += 1;
      const activeRender = renderRef.current;
      const doc = docRef.current;
      renderRef.current = null;
      docRef.current = null;
      try {
        activeRender?.cancel();
      } catch {}
      void doc?.cleanup().catch(() => undefined);
      void task?.destroy().catch(() => undefined);
    };
  }, [path]);

  const render = useCallback(async (pageNumber: number, zoomScale: number, containerWidth: number) => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (!doc || !canvas) return;
    const gen = ++renderGenRef.current;
    while (renderRef.current) {
      const previous = renderRef.current;
      renderRef.current = null;
      try {
        previous.cancel();
      } catch {}
      await previous.promise.catch(() => undefined);
    }
    if (gen !== renderGenRef.current || docRef.current !== doc) return;
    try {
      const pdfPage = await doc.getPage(pageNumber);
      if (gen !== renderGenRef.current || docRef.current !== doc) return;
      const measuredWidth = containerWidth > 0 ? containerWidth : Math.floor(viewRef.current?.clientWidth ?? 0);
      const ratio = window.devicePixelRatio || 1;
      const base = pdfPage.getViewport({ scale: 1 });
      const maxFitScale = computeFitScale(measuredWidth, base.width);
      const fitScale = Math.min(1, maxFitScale);
      const scale = Math.min(maxFitScale, fitScale * zoomScale);
      const viewport = pdfPage.getViewport({ scale: scale * ratio });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${Math.floor(base.width * scale)}px`;
      canvas.style.height = `${Math.floor(base.height * scale)}px`;
      const task = pdfPage.render({ canvas, viewport });
      renderRef.current = task;
      try {
        await task.promise;
      } finally {
        if (renderRef.current === task) renderRef.current = null;
      }
    } catch (e) {
      if ((e as Error)?.name !== "RenderingCancelledException" && gen === renderGenRef.current) {
        setError(errorMessage(e));
      }
    }
  }, []);

  useEffect(() => {
    if (!ready || pages <= 0) return;
    void render(page, zoom.zoom, viewportWidth);
  }, [ready, pages, page, zoom.zoom, viewportWidth, active, render]);

  const prev = () => setPage((p) => Math.max(1, p - 1));
  const next = () => setPage((p) => (pages ? Math.min(pages, p + 1) : 1));
  useArrowKeys(active, prev, next);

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
