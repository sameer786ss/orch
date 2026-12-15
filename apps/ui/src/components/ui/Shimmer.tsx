import type { ReactNode } from "react";

export function ShimmerText({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <span className={className ? `shimmer-text ${className}` : "shimmer-text"}>{children}</span>;
}

export function ShimmerBlock({
  width = 120,
  height = 14,
  label = "Loading",
  className = "",
}: {
  width?: number | string;
  height?: number | string;
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={className ? `shimmer-block ${className}` : "shimmer-block"}
      style={{ width, height }}
      role="status"
      aria-label={label}
    />
  );
}
