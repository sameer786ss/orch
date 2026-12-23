import { memo } from "react";
import { COMPACTION_THRESHOLD_PCT } from "@orch/protocol";
import { Popover as PopoverPrimitive } from "radix-ui";
import { formatBudgetResetDate, formatTokens, formatUsd } from "../../lib/utils";
import { useBudgetQuery } from "../../lib/workspaces";
import { useSettings } from "../shell/SettingsDialog";
import { Button } from "../ui/Button";
import { Meter, meterLevel } from "../ui/Meter";
import { OverlayPresence } from "../ui/overlay";
import { Tooltip } from "../ui/Tooltip";

const RADIUS = 6.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export const ContextRing = memo(function ContextRing({
  contextWindow,
  promptTokens,
  compacting,
}: {
  contextWindow: number;
  promptTokens: number;
  compacting: boolean;
}) {
  const { data: budget } = useBudgetQuery();
  const showSettings = useSettings((s) => s.show);
  const pct = Math.min(100, Math.max(0, Math.round((promptTokens / contextWindow) * 100)));
  const level = meterLevel(pct, 65, COMPACTION_THRESHOLD_PCT);
  const spentPct = budget && budget.limitUsd > 0 ? (budget.spentUsd / budget.limitUsd) * 100 : 0;

  return (
    <PopoverPrimitive.Root>
      <Tooltip content={`Context ${formatTokens(promptTokens)} of ${formatTokens(contextWindow)}${compacting ? " · compacting" : ""}`}>
        <PopoverPrimitive.Trigger asChild>
          <button type="button" className="ring" data-level={level} data-compacting={compacting || undefined} aria-label="Context and usage">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle className="ring-track" cx="8" cy="8" r={RADIUS} />
              <circle className="ring-fill" cx="8" cy="8" r={RADIUS} strokeDasharray={CIRCUMFERENCE} strokeDashoffset={CIRCUMFERENCE * (1 - pct / 100)} />
            </svg>
          </button>
        </PopoverPrimitive.Trigger>
      </Tooltip>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content className="menu usage-pop" side="top" align="end" sideOffset={8} collisionPadding={10}>
          <OverlayPresence />
          <div className="usage-pop-sec">
            <div className="usage-pop-head">
              <b>Context window</b>
              <span>
                {formatTokens(promptTokens)} / {formatTokens(contextWindow)} · {pct}%
              </span>
            </div>
            <Meter value={pct} mark={COMPACTION_THRESHOLD_PCT} level={level} />
            <p>{compacting ? "Compacting older context…" : `Older context compacts automatically at ${COMPACTION_THRESHOLD_PCT}%.`}</p>
          </div>
          {budget && (
            <div className="usage-pop-sec">
              <div className="usage-pop-head">
                <b>This month</b>
                <span>
                  {formatUsd(budget.spentUsd)}
                  {budget.limitUsd > 0 && ` / ${formatUsd(budget.limitUsd)}`}
                </span>
              </div>
              <Meter value={spentPct} level={budget.exceeded ? "danger" : meterLevel(spentPct)} />
              <p>{budget.exceeded ? "Limit reached. " : ""}Resets {formatBudgetResetDate(budget.monthStart)}</p>
            </div>
          )}
          <Button size="sm" variant="subtle" onClick={() => showSettings("usage")}>
            Usage details
          </Button>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
});
