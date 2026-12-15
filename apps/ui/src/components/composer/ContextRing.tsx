import { memo } from "react";
import { COMPACTION_THRESHOLD_PCT } from "@orch/protocol";
import { formatTokens, formatWindow } from "../../lib/utils";
import { Tooltip } from "../ui/Tooltip";

const RADIUS = 6.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

interface ContextRingProps {
  contextWindow?: number;
  promptTokens: number;
  compacting: boolean;
}

export const ContextRing = memo(function ContextRing({
  contextWindow,
  promptTokens,
  compacting,
}: ContextRingProps) {
  const max = contextWindow || 262_144;
  const pct = Math.min(100, Math.max(0, Math.round((promptTokens / max) * 100)));
  const level = pct >= COMPACTION_THRESHOLD_PCT ? "danger" : pct >= 65 ? "warn" : undefined;

  const tip =
    `Context: ${formatTokens(promptTokens)} of ${formatWindow(max)} tokens (${pct}%)` +
    (compacting ? " · Compacting context…" : ` · Auto-compacts at ${COMPACTION_THRESHOLD_PCT}%`);

  return (
    <Tooltip content={tip}>
      <span
        className="ring"
        data-level={level}
        data-compacting={compacting || undefined}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle className="ring-track" cx="8" cy="8" r={RADIUS} />
          <circle
            className="ring-fill"
            cx="8"
            cy="8"
            r={RADIUS}
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - pct / 100)}
          />
        </svg>
      </span>
    </Tooltip>
  );
});
