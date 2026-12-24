import { useState } from "react";
import type { TaskStepStatus, ThreadStatusDto } from "@orch/api-client";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { Icon } from "../ui/Icon";
import { ProgressRing } from "../ui/Meter";
import { Orbit, ShimmerText } from "../ui/Shimmer";

function StepGlyph({ status }: { status: TaskStepStatus }) {
  if (status === "completed") return <Icon name="check-c" className="plan-glyph" data-state="completed" />;
  if (status === "in_progress") return <Orbit />;
  if (status === "failed") return <Icon name="alert" className="plan-glyph" data-state="failed" />;
  return <span className="plan-dot" aria-hidden="true" />;
}

export function StatusDock({ status }: { status: ThreadStatusDto }) {
  const [open, setOpen] = useState(false);
  const steps = status.steps;
  const active = steps.find((s) => s.status === "in_progress") ?? null;
  const failed = steps.find((s) => s.status === "failed") ?? null;
  const done = steps.reduce((n, s) => n + (s.status === "completed" ? 1 : 0), 0);
  const summary = active?.title ?? (done === steps.length ? "Plan complete" : (status.title ?? failed?.title ?? steps[steps.length - 1]!.title));

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="plan">
      <CollapsiblePrimitive.Trigger asChild>
        <button type="button" className="plan-head" aria-label={open ? "Collapse plan" : "Expand plan"}>
          <ProgressRing ratio={done / steps.length} radius={6} className="plan-ring" live={Boolean(active)} />
          <span className="plan-title truncate">{active ? <ShimmerText>{summary}</ShimmerText> : summary}</span>
          <span className="plan-count">
            {done}/{steps.length}
          </span>
          <Icon name="chev-u" className="plan-chevron" />
        </button>
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Content className="collapse-body">
        <div className="collapse-inner">
          <div className="plan-list" role="list">
            {steps.map((step) => (
              <div key={step.id} role="listitem" className="plan-step" data-state={step.status}>
                <StepGlyph status={step.status} />
                <span className="truncate">{step.status === "in_progress" ? <ShimmerText>{step.title}</ShimmerText> : step.title}</span>
              </div>
            ))}
          </div>
        </div>
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  );
}
