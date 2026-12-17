import type { ReactNode } from "react";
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

export function ShimmerBlock({
  width = 120,
  height = 14,
  label = "Loading",
  className,
}: {
  width?: number | string;
  height?: number | string;
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={cx("shimmer-block", className)}
      style={{ width, height }}
      role="status"
      aria-label={label}
    />
  );
}
