import { useEffect, useState } from "react";
import { Dithering, GrainGradient } from "@paper-design/shaders-react";

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  return reduced;
}

/**
 * Animated hardware-accelerated dot-matrix backdrop for the Sign-In screen.
 * Uses Orch's exact vermilion brand color (#fd4518) on warm obsidian (#0a0909).
 */
export function DotMatrixBackdrop() {
  const reduced = useReducedMotion();

  return (
    <div className="backdrop-layer backdrop-matrix" aria-hidden="true">
      <Dithering
        colorBack="#0a0909"
        colorFront="#fd4518"
        shape="warp"
        type="4x4"
        size={2.5}
        scale={1.15}
        speed={reduced ? 0 : 0.28}
        style={{ width: "100%", height: "100%" }}
      />
      <div className="backdrop-vignette" />
    </div>
  );
}

/**
 * Subtle Orch-native vermilion aurora + precision dot-matrix backdrop for Home mode.
 */
export function AuroraBackdrop() {
  const reduced = useReducedMotion();

  return (
    <div className="backdrop-layer backdrop-aurora" aria-hidden="true">
      <GrainGradient
        colorBack="#111010"
        colors={["#3d1106", "#7a1d08", "#fd4518", "#54190a"]}
        softness={0.86}
        intensity={0.38}
        noise={0.14}
        shape="wave"
        scale={1.1}
        speed={reduced ? 0 : 0.2}
        style={{ width: "100%", height: "100%" }}
      />
      <div className="backdrop-dots" />
      <div className="backdrop-fade" />
    </div>
  );
}
