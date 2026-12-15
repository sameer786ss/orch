import { memo } from "react";
import type { OmProgressSnapshot } from "../../lib/store";
import { formatTokens, formatWindow } from "../../lib/utils";
import { Tooltip } from "../ui/Tooltip";

const RADIUS = 6.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

interface ContextRingProps {
  contextWindow?: number;
  usage: {
    contextTokens: number;
    cachedTokens?: number;
    inputTokens?: number;
    outputTokens?: number;
  };
  omProgress?: OmProgressSnapshot | null;
}

export const ContextRing = memo(function ContextRing({
  contextWindow,
  usage,
  omProgress,
}: ContextRingProps) {
  const max = contextWindow || 262144;
  const { contextTokens, cachedTokens, inputTokens } = usage;
  const pct = Math.min(100, Math.max(0, Math.round((contextTokens / max) * 100)));
  const isCompacting = omProgress?.status === "observing" || omProgress?.status === "reflecting";
  const level = pct >= 85 ? "danger" : pct >= 70 ? "warn" : undefined;
  const cacheBase = inputTokens && inputTokens > 0 ? inputTokens : contextTokens;
  const cacheHit =
    cacheBase > 0 && cachedTokens !== undefined
      ? Math.min(100, Math.max(0, Math.round((cachedTokens / cacheBase) * 100)))
      : null;

  const memoryDetail = omProgress
    ? isCompacting
      ? omProgress.status === "reflecting"
        ? " · Reflecting memory…"
        : " · Compacting memory…"
      : omProgress.observationTokens > 0 || omProgress.pendingTokens > 0
        ? ` · Memory: ${formatTokens(omProgress.observationTokens)} observed` +
          (omProgress.pendingTokens > 0 ? `, ${formatTokens(omProgress.pendingTokens)} pending` : "")
        : ""
    : "";

  const tip =
    `Context: ${formatTokens(contextTokens)} of ${formatWindow(max)} tokens (${pct}%)` +
    (cacheHit !== null ? `, ${cacheHit}% cached` : "") +
    memoryDetail;

  return (
    <Tooltip content={tip}>
      <span
        className="ring"
        data-level={level}
        data-compacting={isCompacting || undefined}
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
