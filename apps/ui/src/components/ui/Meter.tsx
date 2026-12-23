import { cx } from "../../lib/utils";

export function Meter({ value, mark, level }: { value: number; mark?: number; level?: "warn" | "danger" }) {
  const pct = Math.min(100, Math.max(0, value));
  return (
    <span className="meter" data-level={level} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <i style={{ width: `${pct}%` }} />
      {mark !== undefined && <b style={{ left: `${mark}%` }} />}
    </span>
  );
}

export function meterLevel(pct: number, warn = 75, danger = 90): "warn" | "danger" | undefined {
  return pct >= danger ? "danger" : pct >= warn ? "warn" : undefined;
}

export function ProgressRing({
  ratio,
  radius = 6.5,
  className,
  live,
}: {
  ratio: number;
  radius?: number;
  className?: string;
  live?: boolean;
}) {
  const clamped = Math.min(1, Math.max(0, ratio));
  const circumference = 2 * Math.PI * radius;
  return (
    <svg viewBox="0 0 16 16" className={cx(className)} data-live={live ? "" : undefined} aria-hidden="true">
      <circle className="ring-track" cx="8" cy="8" r={radius} />
      <circle
        className="ring-fill"
        cx="8"
        cy="8"
        r={radius}
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - clamped)}
      />
    </svg>
  );
}
