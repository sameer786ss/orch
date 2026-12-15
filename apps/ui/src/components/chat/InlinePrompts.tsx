import { useEffect, useMemo, useState } from "react";
import {
  extractPlanDetails,
  formatApprovalDetail,
  inferToolDisplay,
} from "@orch/protocol";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useArtifactsStore } from "../../lib/artifacts";
import { MOTION_EXPAND, MOTION_FAST } from "../../lib/motion";
import {
  useChatStore,
  type PendingApprovalItem,
  type PendingSuspensionItem,
} from "../../lib/store";
import { getBasename } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Markdown } from "./Markdown";

interface AskOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

function parseAskOptions(raw: unknown): AskOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AskOption[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.label !== "string" || !rec.label.trim()) continue;
    out.push({
      label: rec.label,
      description: typeof rec.description === "string" ? rec.description : undefined,
      recommended: rec.recommended === true,
    });
  }
  return out;
}

export function InlineApprovalCard({ approval }: { approval: PendingApprovalItem }) {
  const approveTool = useChatStore((s) => s.approveTool);
  const [busy, setBusy] = useState(false);

  const display = useMemo(
    () => approval.display ?? inferToolDisplay(approval.toolName, approval.args),
    [approval.display, approval.toolName, approval.args],
  );
  const detail = useMemo(
    () => approval.detail ?? formatApprovalDetail(approval.args),
    [approval.detail, approval.args],
  );

  useEffect(() => {
    setBusy(false);
  }, [approval.toolCallId]);

  const act = async (approved: boolean, alwaysAllowCategory = false) => {
    if (busy) return;
    setBusy(true);
    try {
      await approveTool(approval.toolCallId, approved, alwaysAllowCategory);
    } finally {
      setBusy(false);
    }
  };

  return (
    <m.div
      className="prompt-card"
      data-kind="approval"
      role="region"
      aria-label="Tool approval"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={MOTION_FAST}
    >
      <div className="prompt-card-body">
        <div className="prompt-card-head">
          <span className="prompt-card-badge" data-tone="warn">
            <Codicon name="warning" />
            <span>Approval required</span>
          </span>
          <strong className="prompt-card-title truncate">
            {display.activeLabel || display.label} · <code>{approval.toolName}</code>
          </strong>
        </div>
        {detail && <pre className="prompt-card-code selectable">{detail}</pre>}
      </div>
      <div className="prompt-card-foot">
        <span className="prompt-card-hint">Allow this action to continue?</span>
        <span className="grow" />
        <Button size="sm" variant="subtle" disabled={busy} onClick={() => void act(false)}>
          Deny
        </Button>
        <Button size="sm" variant="subtle" disabled={busy} onClick={() => void act(true, true)}>
          Always allow
        </Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(true)}>
          Approve
        </Button>
      </div>
    </m.div>
  );
}

export function InlineSuspensionCard({ suspension }: { suspension: PendingSuspensionItem }) {
  const respondToolSuspension = useChatStore((s) => s.respondToolSuspension);
  const [answer, setAnswer] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [showPlan, setShowPlan] = useState(false);
  const [busy, setBusy] = useState(false);

  const payload = (suspension.suspendPayload ?? {}) as Record<string, unknown>;
  const options = useMemo(() => parseAskOptions(payload.options), [payload.options]);
  const isMulti = payload.selectionMode === "multi_select";

  useEffect(() => {
    setAnswer("");
    setSelected([]);
    setShowPlan(false);
    setBusy(false);
  }, [suspension.toolCallId]);

  const submitResume = async (resumeData: unknown) => {
    if (busy) return;
    setBusy(true);
    try {
      await respondToolSuspension(suspension.toolCallId, resumeData);
    } finally {
      setBusy(false);
    }
  };

  if (suspension.toolName === "submit_plan") {
    const { title, planBody, planPath } = extractPlanDetails(payload);
    const hasPlanBody = Boolean(planBody.trim());

    const openPlanInPanel = () => {
      const artifacts = useArtifactsStore.getState();
      if (hasPlanBody) {
        const label = planPath ? getBasename(planPath) || "Plan.md" : `${title}.md`;
        artifacts.openInlineDocument({
          id: `plan:${suspension.toolCallId}`,
          label,
          content: planBody,
          path: planPath,
        });
      } else if (planPath) {
        artifacts.openFile(planPath);
      }
    };

    return (
      <m.div
        className="prompt-card"
        data-kind="plan"
        role="region"
        aria-label="Plan approval"
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={MOTION_FAST}
      >
        <div className="prompt-card-body">
          <div className="prompt-card-head">
            <span className="prompt-card-badge" data-tone="accent">
              <Codicon name="list-tree" />
              <span>Plan review</span>
            </span>
            <strong className="prompt-card-title truncate">{title}</strong>
            <span className="grow" />
            {hasPlanBody && (
              <Button size="xs" variant="subtle" onClick={() => setShowPlan((v) => !v)}>
                {showPlan ? "Hide plan" : "Preview"}
              </Button>
            )}
            {(hasPlanBody || planPath) && (
              <Button size="xs" variant="subtle" onClick={openPlanInPanel}>
                Open plan
              </Button>
            )}
          </div>
          <AnimatePresence initial={false}>
            {showPlan && hasPlanBody && (
              <m.div
                key="plan-preview"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={MOTION_EXPAND}
                style={{ overflow: "hidden" }}
              >
                <div className="prompt-card-plan selectable">
                  <Markdown>{planBody}</Markdown>
                </div>
              </m.div>
            )}
          </AnimatePresence>
          <input
            type="text"
            className="prompt-card-input"
            value={answer}
            disabled={busy}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder="Optional feedback for changes…"
            onKeyDown={(e) => {
              if (e.key === "Enter" && answer.trim()) {
                e.preventDefault();
                void submitResume({ action: "rejected", feedback: answer.trim() });
              }
            }}
          />
        </div>
        <div className="prompt-card-foot">
          <span className="prompt-card-hint">Approve to switch to Build mode</span>
          <span className="grow" />
          <Button
            size="sm"
            variant="subtle"
            disabled={busy}
            onClick={() =>
              void submitResume({
                action: "rejected",
                feedback: answer.trim() || "Needs adjustments",
              })
            }
          >
            Request changes
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={busy}
            onClick={() => void submitResume({ action: "approved" })}
          >
            Approve plan
          </Button>
        </div>
      </m.div>
    );
  }

  const question =
    typeof payload.question === "string"
      ? payload.question
      : typeof payload.message === "string"
        ? payload.message
        : `Input needed for ${suspension.toolName}`;

  const toggleOption = (label: string) => {
    setSelected((prev) =>
      prev.includes(label) ? prev.filter((item) => item !== label) : [...prev, label],
    );
  };

  const submitAsk = () => {
    const custom = answer.trim();
    if (isMulti) {
      const combined = custom ? [...selected, custom] : selected;
      if (combined.length === 0) return;
      void submitResume(combined);
      return;
    }
    if (custom) {
      void submitResume(custom);
    }
  };

  const canSubmit = isMulti
    ? selected.length > 0 || Boolean(answer.trim())
    : Boolean(answer.trim());

  return (
    <m.div
      className="prompt-card"
      data-kind="ask"
      role="region"
      aria-label="Question prompt"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={MOTION_FAST}
    >
      <div className="prompt-card-body">
        <div className="prompt-card-head">
          <span className="prompt-card-badge" data-tone="accent">
            <Codicon name="comment" />
            <span>{isMulti ? "Select options" : "Question"}</span>
          </span>
        </div>
        <div className="prompt-card-question selectable">{question}</div>
        {options.length > 0 && (
          <div className="prompt-options">
            {options.map((opt) => {
              const checked = selected.includes(opt.label);
              return (
                <button
                  key={opt.label}
                  type="button"
                  disabled={busy}
                  className="prompt-option"
                  data-selected={checked || undefined}
                  onClick={() => {
                    if (isMulti) {
                      toggleOption(opt.label);
                    } else {
                      void submitResume(opt.label);
                    }
                  }}
                >
                  <span className="prompt-option-row">
                    <span className="prompt-option-label">{opt.label}</span>
                    {opt.recommended && <span className="prompt-option-rec">Recommended</span>}
                    {isMulti && (
                      <span className="prompt-option-check">
                        {checked && <Codicon name="check" />}
                      </span>
                    )}
                  </span>
                  {opt.description && (
                    <span className="prompt-option-desc">{opt.description}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        <input
          type="text"
          className="prompt-card-input"
          value={answer}
          disabled={busy}
          onChange={(e) => setAnswer(e.target.value)}
          placeholder={options.length > 0 ? "Or type a custom response…" : "Type your response…"}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canSubmit) {
              e.preventDefault();
              submitAsk();
            }
          }}
        />
      </div>
      <div className="prompt-card-foot">
        <span className="prompt-card-hint">
          {options.length > 0 && !isMulti
            ? "Click an option or type a reply"
            : isMulti
              ? `${selected.length} selected`
              : "Press Enter to submit"}
        </span>
        <span className="grow" />
        <Button size="sm" variant="primary" disabled={busy || !canSubmit} onClick={submitAsk}>
          Submit
        </Button>
      </div>
    </m.div>
  );
}
