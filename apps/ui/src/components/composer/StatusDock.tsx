import { useState } from "react";
import type { TaskStepStatus, ThreadStatusDto } from "@orch/api-client";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { MOTION_SMOOTH } from "../../lib/motion";
import { Icon } from "../ui/Icon";
import { Orbit, ShimmerText } from "../ui/Shimmer";

const RING = 2 * Math.PI * 6;

function StepGlyph({ status }: { status: TaskStepStatus }) {
  if (status === "completed") return <Icon name="check-c" className="plan-glyph" data-state="completed" />;
  if (status === "in_progress") return <Orbit className="plan-glyph" />;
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
          <svg viewBox="0 0 16 16" className="plan-ring" data-live={active ? "" : undefined} aria-hidden="true">
            <circle className="ring-track" cx="8" cy="8" r="6" />
            <circle className="ring-fill" cx="8" cy="8" r="6" strokeDasharray={RING} strokeDashoffset={RING * (1 - done / steps.length)} />
          </svg>
          <span className="plan-title truncate">{active ? <ShimmerText>{summary}</ShimmerText> : summary}</span>
          <span className="plan-count">
            {done}/{steps.length}
          </span>
          <Icon name="chev-u" className="plan-chevron" />
        </button>
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div className="collapse-body" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={MOTION_SMOOTH}>
              <div className="plan-list" role="list">
                {steps.map((step) => (
                  <div key={step.id} role="listitem" className="plan-step" data-state={step.status}>
                    <StepGlyph status={step.status} />
                    <span className="truncate">{step.status === "in_progress" ? <ShimmerText>{step.title}</ShimmerText> : step.title}</span>
                  </div>
                ))}
              </div>
            </m.div>
          </CollapsiblePrimitive.Content>
        )}
      </AnimatePresence>
    </CollapsiblePrimitive.Root>
  );
}
