import { useCallback, useEffect, useRef, useState } from "react";
import { renderAsync } from "docx-preview";
import { readBinaryFile } from "../../../lib/files";
import { runtime } from "../../../lib/runtime";
import { errorMessage } from "../../../lib/transport";
import { ViewerState, ViewerToolbar, useZoom } from "./ViewerToolbar";

const SHADOW_BASE_CSS = `
:host {
  display: block;
  color: #1a1a1a;
  color-scheme: light;
  font-family: Calibri, "Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif;
  font-size: 11pt;
  line-height: 1.4;
  text-align: left;
  cursor: auto;
  user-select: text;
  -webkit-user-select: text;
}
*, *::before, *::after {
  box-sizing: border-box;
  user-select: text;
  -webkit-user-select: text;
}
.docx-pages {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20px;
}
.docx-pages > section.docx {
  background: #ffffff;
  color: #1a1a1a;
  border-radius: 6px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.06);
  margin: 0 !important;
}
.docx-pages img {
  max-width: 100%;
  height: auto;
}
.docx-pages a {
  color: #1a56db;
  text-decoration: underline;
  cursor: pointer;
}
`;

export function DocxViewer({ path }: { path: string }) {
  const viewRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<ShadowRoot | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const zoom = useZoom(0.4, 2.5, 0.1);

  const measureContent = useCallback(() => {
    const content = contentRef.current;
    if (!content) return;
    const width = Math.ceil(content.scrollWidth);
    const height = Math.ceil(content.scrollHeight);
    if (width > 0 && height > 0) {
      setNatural((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
    }
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    let raf = 0;
    const commit = (rawWidth: number) => {
      const width = Math.floor(rawWidth);
      if (width > 0) setViewportWidth((prev) => (prev === width ? prev : width));
    };
    commit(view.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? view.clientWidth;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => commit(width));
    });
    observer.observe(view);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let contentObserver: ResizeObserver | null = null;
    setLoading(true);
    setError(null);
    setNatural({ width: 0, height: 0 });

    readBinaryFile(path)
      .then(async (buffer) => {
        const host = hostRef.current;
        if (cancelled || !host) return;
        const shadow = shadowRef.current ?? host.shadowRoot ?? host.attachShadow({ mode: "open" });
        shadowRef.current = shadow;
        shadow.replaceChildren();

        const baseStyle = document.createElement("style");
        baseStyle.textContent = SHADOW_BASE_CSS;
        const styleHost = document.createElement("div");
        const contentHost = document.createElement("div");
        contentHost.className = "docx-pages";
        contentHost.addEventListener("click", (e) => {
          const anchor = e.target instanceof Element ? e.target.closest("a") : null;
          if (!anchor) return;
          const href = anchor.getAttribute("href")?.trim() ?? "";
          e.preventDefault();
          if (!href || href.startsWith("#")) return;
          try {
            const parsed = new URL(href);
            if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
              void runtime.openExternal(href);
            }
          } catch {
          }
        });
        contentRef.current = contentHost;
        shadow.append(baseStyle, styleHost, contentHost);

        await renderAsync(buffer, contentHost, styleHost, {
          inWrapper: false,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          useBase64URL: true,
        });
        if (cancelled) return;

        contentObserver = new ResizeObserver(() => measureContent());
        contentObserver.observe(contentHost);
        requestAnimationFrame(measureContent);
      })
      .then(
        () => !cancelled && setLoading(false),
        (e) => {
          if (cancelled) return;
          setError(errorMessage(e));
          setLoading(false);
        }
      );

    return () => {
      cancelled = true;
      contentObserver?.disconnect();
      contentRef.current = null;
    };
  }, [path, measureContent]);

  const ready = !loading && !error;

  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => {
      const view = viewRef.current;
      if (view && view.clientWidth > 0) setViewportWidth(Math.floor(view.clientWidth));
      measureContent();
    });
    return () => cancelAnimationFrame(frame);
  }, [ready, measureContent]);

  const maxFitScale =
    viewportWidth > 48 && natural.width > 0 ? Math.max(0.1, (viewportWidth - 48) / natural.width) : 1;
  const fitScale = Math.min(1, maxFitScale);
  const scale = Math.min(maxFitScale, fitScale * zoom.zoom);
  const sized = natural.width > 0 && natural.height > 0;

  return (
    <>
      <ViewerToolbar path={path} zoom={ready ? zoom : undefined} />
      <ViewerState loading={loading} error={error} label="Loading document…" />
      <div ref={viewRef} className="canvas-view" hidden={!ready}>
        <div
          className="docx-stage"
          style={
            sized
              ? {
                  width: Math.ceil(natural.width * scale),
                  height: Math.ceil(natural.height * scale),
                }
              : undefined
          }
        >
          <div
            className="docx-scale"
            style={sized ? { width: natural.width, transform: `scale(${scale})` } : undefined}
          >
            <div ref={hostRef} className="docx-host selectable" />
          </div>
        </div>
      </div>
    </>
  );
}
