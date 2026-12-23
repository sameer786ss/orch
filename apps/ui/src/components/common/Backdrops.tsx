import { useEffect, useRef } from "react";
import { useOverlayStore } from "../ui/overlay";

const VERTEX = "#version 300 es\nin vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
const FRAGMENT = `#version 300 es
precision highp float;uniform vec2 r;uniform float t,k,cell;out vec4 o;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p),u=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),u.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),u.x),u.y);}
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<5;i++){v+=a*n(p);p=p*2.03+7.1;a*=.5;}return v;}
void main(){vec2 g=floor(gl_FragCoord.xy/cell)*cell+cell*.5,q=(g-.5*r)/r.y;float s=t*.045;vec2 w=vec2(fbm(q*1.35+vec2(s,-s)),fbm(q*1.35+vec2(-s*.8,s*1.2)+4.3));float v=clamp(smoothstep(.43,.92,fbm(q*1.05+2.4*w+vec2(0.,s*1.6)))*k,0.,1.);float d=length(fract(gl_FragCoord.xy/cell)-.5),rad=.48*sqrt(v),a=(1.-smoothstep(rad-.07,rad+.03,d))*(.3+.7*v);o=vec4(vec3(.99,.29,.1)*a,a);}`;

export function EmberField({ strength = 1, active = true, className }: { strength?: number; active?: boolean; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const overlayOpen = useOverlayStore((s) => s.count > 0);
  const pausedRef = useRef(false);
  const paused = overlayOpen || !active;

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    const canvas = ref.current;
    const gl = canvas?.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!canvas || !gl) return;
    const prog = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      gl.attachShader(prog, sh);
    }
    gl.bindAttribLocation(prog, 0, "p");
    gl.linkProgram(prog);
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const [uR, uT, uK, uCell] = ["r", "t", "k", "cell"].map((n) => gl.getUniformLocation(prog, n));
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const t0 = performance.now();
    let raf = 0;
    const draw = (now: number) => {
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
      gl.uniform2f(uR, w, h);
      gl.uniform1f(uT, (now - t0) / 1000 + 40);
      gl.uniform1f(uK, strength);
      gl.uniform1f(uCell, 7 * dpr);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const loop = (now: number) => {
      if (!pausedRef.current && !document.hidden) draw(now);
      raf = requestAnimationFrame(loop);
    };
    const ro = new ResizeObserver(() => draw(performance.now()));
    ro.observe(canvas);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) draw(t0);
    else raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, [strength]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
