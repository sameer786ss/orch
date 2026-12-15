import { useEffect, useRef, useState, type RefObject } from "react";
import { Dithering, GrainGradient } from "@paper-design/shaders-react";
import { useOverlayStore } from "../ui/overlay";

const SHADER_GL_ATTRS: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  failIfMajorPerformanceCaveat: true,
  powerPreference: "default",
};

const SHADER_MAX_PIXELS = __ORCH_IS_WEB__ ? 1280 * 720 : 960 * 540;
const SHADER_STYLE = { width: "100%", height: "100%", display: "block" } as const;

let webgl2Supported: boolean | null = null;

function supportsWebGL2(): boolean {
  if (webgl2Supported !== null) return webgl2Supported;
  if (typeof document === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", SHADER_GL_ATTRS);
    if (!gl) {
      webgl2Supported = false;
      return false;
    }
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    webgl2Supported = true;
    return true;
  } catch {
    webgl2Supported = false;
    return false;
  }
}

function useBackdropController(active: boolean, containerRef: RefObject<HTMLDivElement | null>) {
  const overlayOpen = useOverlayStore((s) => s.count > 0);
  const [ready, setReady] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches),
  );
  const [docVisible, setDocVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  );
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document === "undefined" ? true : document.hasFocus(),
  );
  const [resizing, setResizing] = useState(false);
  const [inView, setInView] = useState(true);

  useEffect(() => {
    if (!supportsWebGL2()) return;
    const id = window.requestAnimationFrame(() => setReady(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    let resizeTimer: number | undefined;
    const onVisibility = () => setDocVisible(document.visibilityState === "visible");
    const onFocus = () => setWindowFocused(true);
    const onBlur = () => setWindowFocused(false);
    const onResize = () => {
      setResizing((prev) => (prev ? prev : true));
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => setResizing(false), 140);
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      window.clearTimeout(resizeTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) setInView(entry.isIntersecting);
      },
      { threshold: 0.01 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onLost = (event: Event) => {
      event.preventDefault();
    };
    const onRestored = () => {
      setEpoch((n) => n + 1);
    };
    el.addEventListener("webglcontextlost", onLost, true);
    el.addEventListener("webglcontextrestored", onRestored, true);
    return () => {
      el.removeEventListener("webglcontextlost", onLost, true);
      el.removeEventListener("webglcontextrestored", onRestored, true);
    };
  }, [containerRef]);

  return {
    ready,
    epoch,
    running: active && ready && !reduced && docVisible && windowFocused && !resizing && inView && !overlayOpen,
  };
}

export function DotMatrixBackdrop({ active = true }: { active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { ready, epoch, running } = useBackdropController(active, ref);

  return (
    <div ref={ref} className="backdrop-layer backdrop-matrix" aria-hidden="true">
      <div className="backdrop-canvas" data-ready={ready || undefined}>
        {ready && (
          <Dithering
            key={epoch}
            width="100%"
            height="100%"
            fit="cover"
            colorBack="#0a0909"
            colorFront="#fd4518"
            shape="warp"
            type="4x4"
            size={2.5}
            scale={1.15}
            speed={running ? 0.28 : 0}
            minPixelRatio={1}
            maxPixelCount={SHADER_MAX_PIXELS}
            webGlContextAttributes={SHADER_GL_ATTRS}
            style={SHADER_STYLE}
          />
        )}
      </div>
      <div className="backdrop-vignette" />
    </div>
  );
}

export function AuroraBackdrop({ active = true }: { active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const { ready, epoch, running } = useBackdropController(active, ref);

  return (
    <div ref={ref} className="backdrop-layer backdrop-aurora" aria-hidden="true">
      <div className="backdrop-canvas" data-ready={ready || undefined}>
        {ready && (
          <GrainGradient
            key={epoch}
            width="100%"
            height="100%"
            fit="cover"
            colorBack="#111010"
            colors={["#3d1106", "#7a1d08", "#fd4518", "#54190a"]}
            softness={0.86}
            intensity={0.38}
            noise={0.14}
            shape="wave"
            scale={1.1}
            speed={running ? 0.2 : 0}
            minPixelRatio={1}
            maxPixelCount={SHADER_MAX_PIXELS}
            webGlContextAttributes={SHADER_GL_ATTRS}
            style={SHADER_STYLE}
          />
        )}
      </div>
      <div className="backdrop-dots" />
      <div className="backdrop-fade" />
    </div>
  );
}
