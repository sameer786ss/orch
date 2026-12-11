import { useEffect, useRef, useState, type RefObject } from "react";
import { Dithering, GrainGradient } from "@paper-design/shaders-react";
import { useOverlayStore } from "../ui/overlay";

const SHADER_GL_ATTRS: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
  failIfMajorPerformanceCaveat: false,
  powerPreference: "high-performance",
};

const SHADER_MAX_PIXELS = 1920 * 1080 * 4;
const SHADER_STYLE = { width: "100%", height: "100%", display: "block" } as const;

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
  const [inView, setInView] = useState(true);

  useEffect(() => {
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
    if (typeof document === "undefined") return;
    const onVisibility = () => setDocVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    let rafId = 0;
    let cleanup: (() => void) | undefined;
    const watchDpr = () => {
      cleanup?.();
      const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      const onChange = () => {
        window.cancelAnimationFrame(rafId);
        rafId = window.requestAnimationFrame(() => {
          window.dispatchEvent(new Event("resize"));
        });
        watchDpr();
      };
      mq.addEventListener("change", onChange);
      cleanup = () => mq.removeEventListener("change", onChange);
    };
    watchDpr();
    return () => {
      window.cancelAnimationFrame(rafId);
      cleanup?.();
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

  useEffect(() => {
    if (!active || !ready) return;
    const id = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
    return () => window.cancelAnimationFrame(id);
  }, [active, ready]);

  return {
    ready,
    epoch,
    running: active && ready && !reduced && docVisible && inView && !overlayOpen,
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
