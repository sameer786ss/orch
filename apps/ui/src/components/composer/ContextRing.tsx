import { useState } from "react";
import { getClientConstants } from "@orch/api-client/pure";
import { Popover as PopoverPrimitive } from "radix-ui";
import { formatBudgetResetDate, formatTokens, formatUsd } from "../../lib/utils";
import { useBudgetQuery } from "../../lib/workspaces";
import { useSettings } from "../shell/shellStore";
import { Button } from "../ui/Button";
import { Meter, meterLevel, ProgressRing } from "../ui/Meter";
import { Tooltip } from "../ui/Tooltip";

export function ContextRing({
  contextWindow,
  promptTokens,
  cachedTokens,
  totalInputTokens,
  totalOutputTokens,
  totalReasoningTokens,
  totalCachedTokens,
  compacting,
}: {
  contextWindow: number;
  promptTokens: number;
  cachedTokens: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalReasoningTokens: number;
  totalCachedTokens: number;
  compacting: boolean;
}) {
  const compactionThresholdPct = getClientConstants().compactionThresholdPct;
  const [popOpen, setPopOpen] = useState(false);
  const { data: budget } = useBudgetQuery();
  const showSettings = useSettings((s) => s.show);
  const pct = Math.min(100, Math.max(0, Math.round((promptTokens / contextWindow) * 100)));
  const cachedPct = promptTokens > 0 ? Math.min(100, Math.max(0, Math.round((cachedTokens / promptTokens) * 100))) : 0;
  const totalCachedPct = totalInputTokens > 0
    ? Math.min(100, Math.max(0, Math.round((totalCachedTokens / totalInputTokens) * 100)))
    : 0;
  const level = meterLevel(pct, 65, compactionThresholdPct);
  const spentPct = budget && budget.limitUsd > 0 ? (budget.spentUsd / budget.limitUsd) * 100 : 0;

  return (
    <PopoverPrimitive.Root open={popOpen} onOpenChange={setPopOpen}>
      <Tooltip content={popOpen ? null : `Context ${formatTokens(promptTokens)} of ${formatTokens(contextWindow)}${promptTokens > 0 ? ` · ${cachedPct}% cached` : ""}${compacting ? " · compacting" : ""}`}>
        <PopoverPrimitive.Trigger asChild>
          <button type="button" className="ring" data-level={level} data-compacting={compacting || undefined} aria-label="Context and usage">
            <ProgressRing ratio={pct / 100} />
          </button>
        </PopoverPrimitive.Trigger>
      </Tooltip>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content className="menu usage-pop" side="top" align="end" sideOffset={8} collisionPadding={10}>
          <div className="usage-pop-sec">
            <div className="usage-pop-head">
              <b>Context window</b>
              <span>
                {formatTokens(promptTokens)} / {formatTokens(contextWindow)} · {pct}%
              </span>
            </div>
            <Meter value={pct} mark={compactionThresholdPct} level={level} />
            <p>
              {compacting
                ? "Compacting older context…"
                : `${promptTokens > 0 ? `${cachedPct}% cached · ` : ""}Compacts automatically at ${compactionThresholdPct}%.`}
            </p>
          </div>
          {(totalInputTokens > 0 || totalOutputTokens > 0) && (
            <div className="usage-pop-sec">
              <div className="usage-pop-head">
                <b>Conversation</b>
                {totalInputTokens > 0 && <span>{totalCachedPct}% cached</span>}
              </div>
              <div className="usage-pop-grid">
                <span>Input</span>
                <b>{formatTokens(totalInputTokens)}</b>
                <span>Output</span>
                <b>{formatTokens(totalOutputTokens)}</b>
                <span>Reasoning</span>
                <b>{formatTokens(totalReasoningTokens)}</b>
              </div>
            </div>
          )}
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
          <Button size="sm" variant="subtle" onClick={() => { setPopOpen(false); showSettings("usage"); }}>
            Usage details
          </Button>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
