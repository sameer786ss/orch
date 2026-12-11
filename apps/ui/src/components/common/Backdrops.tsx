import { useEffect, useRef, useState } from "react";
import { Dithering, GrainGradient } from "@paper-design/shaders-react";

const SHADER_GL_ATTRS: WebGLContextAttributes = {
  powerPreference: "low-power",
  antialias: false,
  depth: false,
  stencil: false,
  preserveDrawingBuffer: false,
};

const SHADER_MAX_PIXELS = 900_000;

function useShaderRunning(active: boolean, containerRef: React.RefObject<HTMLDivElement | null>): boolean {
  const [reduced, setReduced] = useState(false);
  const [docVisible, setDocVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState === "visible",
  );
  const [inView, setInView] = useState(true);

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

  return active && !reduced && docVisible && inView;
}

/**
 * Animated hardware-accelerated dot-matrix backdrop for the Sign-In screen.
 * Uses Orch's exact vermilion brand color (#fd4518) on warm obsidian (#0a0909).
 */
export function DotMatrixBackdrop({ active = true }: { active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const running = useShaderRunning(active, ref);

  return (
    <div ref={ref} className="backdrop-layer backdrop-matrix" aria-hidden="true">
      <Dithering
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
        style={{ width: "100%", height: "100%" }}
      />
      <div className="backdrop-vignette" />
    </div>
  );
}

/**
 * Subtle Orch-native vermilion aurora + precision dot-matrix backdrop for Home mode.
 */
export function AuroraBackdrop({ active = true }: { active?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const running = useShaderRunning(active, ref);

  return (
    <div ref={ref} className="backdrop-layer backdrop-aurora" aria-hidden="true">
      <GrainGradient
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
        style={{ width: "100%", height: "100%" }}
      />
      <div className="backdrop-dots" />
      <div className="backdrop-fade" />
    </div>
  );
}
