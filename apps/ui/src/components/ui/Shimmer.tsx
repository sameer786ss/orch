import type { CSSProperties, ReactNode } from "react";
import { cx } from "../../lib/utils";

export function ShimmerText({ children }: { children: ReactNode }) {
  return <span className="shimmer-text">{children}</span>;
}

export function Orbit({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={cx("orbit", className)} aria-hidden="true">
      <circle className="orbit-core" cx="8" cy="8" r="1.5" />
      <g className="orbit-ring">
        <circle cx="8" cy="2.6" r="1.6" />
        <circle cx="12.68" cy="10.7" r="1.6" opacity=".6" />
        <circle cx="3.32" cy="10.7" r="1.6" opacity=".32" />
      </g>
    </svg>
  );
}

export function LoadingSpinner({ size, label, className }: { size?: number; label?: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cx("loading-spinner", className)}
      style={size ? ({ "--i": `${size}px` } as CSSProperties) : undefined}
    >
      <circle className="loading-spinner-track" cx="12" cy="12" r="9.5" strokeWidth="2.25" />
      <circle cx="12" cy="12" r="9.5" strokeWidth="2.25" strokeLinecap="round" strokeDasharray="60" strokeDashoffset="44" />
    </svg>
  );
}

export function CenterSpinner({ label }: { label?: string }) {
  return (
    <div className="center">
      <LoadingSpinner size={24} label={label} />
    </div>
  );
}
