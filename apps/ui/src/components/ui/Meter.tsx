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
