import type { CSSProperties, ReactNode } from "react";
import { cx } from "../../lib/utils";

export function ShimmerText({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <span className={cx("shimmer-text", className)}>{children}</span>;
}

export function LoadingSpinner({
  size,
  label,
  className,
}: {
  size?: number;
  label?: string;
  className?: string;
}) {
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
      <circle
        className="loading-spinner-arc"
        cx="12"
        cy="12"
        r="9.5"
        strokeWidth="2.25"
        strokeLinecap="round"
        strokeDasharray="60"
        strokeDashoffset="44"
      />
    </svg>
  );
}
