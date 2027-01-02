import type { CSSProperties, ReactNode } from "react";
import { cx } from "../../lib/utils";

export function ShimmerText({ children }: { children: ReactNode }) {
  return <span className="shimmer-text">{children}</span>;
}

export function Orbit({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cx("orbit", className)}
      aria-hidden="true"
    >
      <g className="orbit-ring">
        <path d="M12 2v4" />
        <path d="m16.2 7.8 2.9-2.9" />
        <path d="M18 12h4" />
        <path d="m16.2 16.2 2.9 2.9" />
        <path d="M12 18v4" />
        <path d="m4.9 19.1 2.9-2.9" />
        <path d="M2 12h4" />
        <path d="m4.9 4.9 2.9 2.9" />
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
