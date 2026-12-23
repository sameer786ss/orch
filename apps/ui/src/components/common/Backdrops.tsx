import { useEffect, useRef } from "react";
import { hasOpenOverlay } from "../../lib/utils";

const VERTEX = "#version 300 es\nin vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
const FRAGMENT = `#version 300 es
precision highp float;uniform vec2 r;uniform float t,k,cell;out vec4 o;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),u.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*n(p);p=p*2.03+7.1;a*=.5;}return v;}
void main(){vec2 g=floor(gl_FragCoord.xy/cell)*cell+cell*.5,q=(g-.5*r)/r.y;float s=t*.045;vec2 w=vec2(fbm(q*1.35+vec2(s,-s)),fbm(q*1.35+vec2(-s*.8,s*1.2)+4.3));float v=clamp(smoothstep(.43,.92,fbm(q*1.05+2.4*w+vec2(0.,s*1.6)))*k,0.,1.);float d=length(fract(gl_FragCoord.xy/cell)-.5),rad=.48*sqrt(v),a=(1.-smoothstep(rad-.07,rad+.03,d))*(.3+.7*v);o=vec4(vec3(.99,.29,.1)*a,a);}`;

export function EmberField({
  strength = 1,
  active = true,
  className,
}: {
  strength?: number;
  active?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const activeRef = useRef(active);
  const strengthRef = useRef(strength);
  const syncRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    activeRef.current = active;
    syncRef.current?.();
  }, [active]);

  useEffect(() => {
    strengthRef.current = strength;
    syncRef.current?.();
  }, [strength]);

  useEffect(() => {
    const canvas = ref.current;
    const gl = canvas?.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
    });
    if (!canvas || !gl) return;

    const prog = gl.createProgram();
    const vs = gl.createShader(gl.VERTEX_SHADER);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    const buf = gl.createBuffer();
    if (!prog || !vs || !fs || !buf) return;

    gl.shaderSource(vs, VERTEX);
    gl.compileShader(vs);
    gl.shaderSource(fs, FRAGMENT);
    gl.compileShader(fs);
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, "p");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(prog);
      gl.deleteBuffer(buf);
      return;
    }

    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const [uR, uT, uK, uCell] = ["r", "t", "k", "cell"].map((name) =>
      gl.getUniformLocation(prog, name),
    );
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const t0 = performance.now();
    let raf = 0;

    const draw = (now: number) => {
      if (gl.isContextLost()) return;
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uR, w, h);
      gl.uniform1f(uT, (now - t0) / 1000 + 40);
      gl.uniform1f(uK, strengthRef.current);
      gl.uniform1f(uCell, 7 * dpr);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const shouldRun = () =>
      activeRef.current && !document.hidden && !reducedMq.matches && !hasOpenOverlay();

    const loop = (now: number) => {
      raf = 0;
      if (!shouldRun()) return;
      draw(now);
      raf = requestAnimationFrame(loop);
    };

    const sync = () => {
      if (shouldRun()) {
        if (raf === 0) raf = requestAnimationFrame(loop);
      } else if (raf !== 0) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    syncRef.current = sync;

    const ro = new ResizeObserver(() => {
      if (activeRef.current && !document.hidden) draw(performance.now());
    });
    ro.observe(canvas);

    const onVisibility = () => sync();
    const onMotion = () => {
      if (reducedMq.matches) draw(t0);
      sync();
    };
    const mo = new MutationObserver(() => sync());
    mo.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ["open", "data-state", "popover"],
    });
    mo.observe(document.body, { childList: true });

    document.addEventListener("visibilitychange", onVisibility);
    reducedMq.addEventListener("change", onMotion);

    draw(t0);
    sync();

    return () => {
      syncRef.current = null;
      if (raf !== 0) cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      reducedMq.removeEventListener("change", onMotion);
      gl.deleteBuffer(buf);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
