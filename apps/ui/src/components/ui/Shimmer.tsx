import type { CSSProperties, ReactNode } from "react";
import { cx } from "../../lib/utils";
import { Codicon } from "./Codicon";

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
    <Codicon
      name="loading"
      spin
      role={label ? "status" : undefined}
      aria-label={label}
      className={cx("loading-spinner", className)}
      style={size ? ({ "--i": `${size}px` } as CSSProperties) : undefined}
    />
  );
}
