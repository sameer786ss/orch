import { useState } from "react";
import type { TaskStepStatus, ThreadStatusDto } from "@orch/api-client";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { MOTION_SMOOTH } from "../../lib/motion";
import { Codicon } from "../ui/Codicon";
import { LoadingSpinner, ShimmerText } from "../ui/Shimmer";

function StepGlyph({ status }: { status: TaskStepStatus }) {
  switch (status) {
    case "completed":
      return <Codicon name="check" className="status-step-icon" data-state="completed" />;
    case "in_progress":
      return <LoadingSpinner size={13} className="status-step-icon" />;
    case "failed":
      return <Codicon name="warning" className="status-step-icon" data-state="failed" />;
    case "pending":
      return <span className="status-step-dot" aria-hidden="true" />;
  }
}

export function StatusDock({ status }: { status: ThreadStatusDto }) {
  const [open, setOpen] = useState(false);

  const steps = status.steps;
  const activeStep = steps.find((s) => s.status === "in_progress") ?? null;
  const completedCount = steps.reduce((n, s) => n + (s.status === "completed" ? 1 : 0), 0);
  const failedStep = steps.find((s) => s.status === "failed") ?? null;
  const summaryText =
    activeStep?.title ?? status.title ?? failedStep?.title ?? steps[steps.length - 1]!.title;
  const isLive = activeStep !== null;

  return (
    <div className="status-dock">
      <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen}>
        <CollapsiblePrimitive.Trigger asChild>
          <button
            type="button"
            className="status-dock-head"
            aria-label={open ? "Collapse task status" : "Expand task status"}
          >
            <span className="status-dock-glyph">
              <StepGlyph
                status={
                  activeStep
                    ? "in_progress"
                    : failedStep
                      ? "failed"
                      : completedCount === steps.length
                        ? "completed"
                        : "pending"
                }
              />
            </span>
            <span className="status-dock-summary truncate">
              {isLive ? <ShimmerText>{summaryText}</ShimmerText> : summaryText}
            </span>
            <span className="status-dock-count">
              {completedCount}/{steps.length}
            </span>
            <Codicon name="chevron-right" className="status-dock-chevron chevron" />
          </button>
        </CollapsiblePrimitive.Trigger>

        <AnimatePresence initial={false}>
          {open && (
            <CollapsiblePrimitive.Content forceMount asChild>
              <m.div
                className="collapse-body"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={MOTION_SMOOTH}
              >
                <div className="status-dock-list" role="list">
                  {steps.map((step) => (
                    <div
                      key={step.id}
                      role="listitem"
                      className="status-dock-item"
                      data-state={step.status}
                    >
                      <span className="status-dock-glyph">
                        <StepGlyph status={step.status} />
                      </span>
                      <span className="status-dock-item-title truncate">
                        {step.status === "in_progress" ? (
                          <ShimmerText>{step.title}</ShimmerText>
                        ) : (
                          step.title
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </m.div>
            </CollapsiblePrimitive.Content>
          )}
        </AnimatePresence>
      </CollapsiblePrimitive.Root>
    </div>
  );
}
