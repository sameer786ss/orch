import { useEffect, useMemo, useState } from "react";
import { useArtifactsStore } from "../../lib/artifacts";
import {
  useChatStore,
  type PendingApprovalItem,
  type PendingSuspensionItem,
  type TaskItemSnapshot,
} from "../../lib/store";
import { inferToolDisplay } from "../../lib/toolDisplay";
import { Markdown } from "../chat/Markdown";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";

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

function formatApprovalDetail(args?: Record<string, unknown>): string | null {
  if (!args || Object.keys(args).length === 0) return null;
  if (typeof args.command === "string" && args.command.trim()) return args.command;
  if (typeof args.path === "string" && args.path.trim()) return args.path;
  if (typeof args.patch === "string" && args.patch.trim()) {
    return args.patch.split("\n").slice(0, 8).join("\n");
  }
  try {
    return JSON.stringify(args, null, 2);
  } catch {
    return null;
  }
}

export function DockedTasksBar({ tasks }: { tasks: TaskItemSnapshot[] }) {
  const [expanded, setExpanded] = useState(false);
  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const activeTask = tasks.find((t) => t.status === "in_progress") ?? null;
  const pendingTask = tasks.find((t) => t.status === "pending") ?? null;
  const allDone = tasks.length > 0 && completedCount === tasks.length;
  const summaryLabel = activeTask
    ? activeTask.activeForm || activeTask.content
    : allDone
      ? "All tasks completed"
      : pendingTask?.content || "Tasks";

  return (
    <div className="composer-tasks" data-expanded={expanded || undefined}>
      <button
        type="button"
        className="composer-tasks-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="composer-tasks-state">
          {activeTask ? (
            <span className="spinner" />
          ) : (
            <Codicon name={allDone ? "check" : "list-tree"} />
          )}
        </span>
        <span className="composer-tasks-title truncate">{summaryLabel}</span>
        <span className="composer-tasks-count">
          {completedCount}/{tasks.length}
        </span>
        <Codicon
          name="chevron-right"
          className={expanded ? "composer-tasks-chevron open" : "composer-tasks-chevron"}
        />
      </button>
      {expanded && (
        <ul className="composer-tasks-list">
          {tasks.map((task) => (
            <li key={task.id} className="composer-task-item" data-status={task.status}>
              <span className="composer-task-mark">
                {task.status === "completed" ? (
                  <Codicon name="check" />
                ) : task.status === "in_progress" ? (
                  <span className="spinner" />
                ) : (
                  <span className="composer-task-dot" />
                )}
              </span>
              <span className="composer-task-text">
                {task.status === "in_progress" ? task.activeForm || task.content : task.content}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ComposerApprovalView({
  approval,
  queueCount,
}: {
  approval: PendingApprovalItem;
  queueCount: number;
}) {
  const approveTool = useChatStore((s) => s.approveTool);
  const [busy, setBusy] = useState(false);
  const display = useMemo(
    () => inferToolDisplay(approval.toolName, approval.args),
    [approval.toolName, approval.args],
  );
  const detail = useMemo(() => formatApprovalDetail(approval.args), [approval.args]);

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
    <div className="composer-takeover" data-kind="approval" role="region" aria-label="Tool approval">
      <div className="composer-takeover-body">
        <div className="composer-takeover-head">
          <span className="composer-takeover-badge" data-tone="warn">
            <Codicon name="warning" />
            <span>Approval required</span>
          </span>
          <strong className="composer-takeover-title truncate">
            {display.activeLabel || display.label} · <code>{approval.toolName}</code>
          </strong>
          {queueCount > 1 && <span className="composer-takeover-queue">1 of {queueCount}</span>}
        </div>
        {detail && <pre className="composer-takeover-code selectable">{detail}</pre>}
      </div>
      <div className="composer-row">
        <span className="composer-takeover-hint">Allow this action to continue?</span>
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
    </div>
  );
}

export function ComposerSuspensionView({
  suspension,
  queueCount,
}: {
  suspension: PendingSuspensionItem;
  queueCount: number;
}) {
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
    const title = typeof payload.title === "string" && payload.title.trim() ? payload.title : "Implementation plan ready";
    const planPath = typeof payload.path === "string" && payload.path.trim() ? payload.path : null;
    const planBody = typeof payload.plan === "string" && payload.plan.trim() ? payload.plan : null;

    return (
      <div className="composer-takeover" data-kind="plan" role="region" aria-label="Plan approval">
        <div className="composer-takeover-body">
          <div className="composer-takeover-head">
            <span className="composer-takeover-badge" data-tone="accent">
              <Codicon name="list-tree" />
              <span>Plan review</span>
            </span>
            <strong className="composer-takeover-title truncate">{title}</strong>
            <span className="grow" />
            {planBody && (
              <Button size="xs" variant="subtle" onClick={() => setShowPlan((v) => !v)}>
                {showPlan ? "Hide plan" : "Preview"}
              </Button>
            )}
            {planPath && (
              <Button
                size="xs"
                variant="subtle"
                onClick={() => useArtifactsStore.getState().openFile(planPath)}
              >
                Open file
              </Button>
            )}
          </div>
          {showPlan && planBody && (
            <div className="composer-takeover-plan selectable">
              <Markdown text={planBody} />
            </div>
          )}
          <input
            type="text"
            className="composer-takeover-input"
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
        <div className="composer-row">
          <span className="composer-takeover-hint">Approve to switch to Build mode</span>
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
      </div>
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
    <div className="composer-takeover" data-kind="ask" role="region" aria-label="Question prompt">
      <div className="composer-takeover-body">
        <div className="composer-takeover-head">
          <span className="composer-takeover-badge" data-tone="accent">
            <Codicon name="comment" />
            <span>{isMulti ? "Select options" : "Question"}</span>
          </span>
          {queueCount > 1 && <span className="composer-takeover-queue">1 of {queueCount}</span>}
        </div>
        <div className="composer-takeover-question selectable">{question}</div>
        {options.length > 0 && (
          <div className="composer-options">
            {options.map((opt) => {
              const checked = selected.includes(opt.label);
              return (
                <button
                  key={opt.label}
                  type="button"
                  disabled={busy}
                  className="composer-option"
                  data-selected={checked || undefined}
                  onClick={() => {
                    if (isMulti) {
                      toggleOption(opt.label);
                    } else {
                      void submitResume(opt.label);
                    }
                  }}
                >
                  <span className="composer-option-row">
                    <span className="composer-option-label">{opt.label}</span>
                    {opt.recommended && <span className="composer-option-rec">Recommended</span>}
                    {isMulti && (
                      <span className="composer-option-check">
                        {checked && <Codicon name="check" />}
                      </span>
                    )}
                  </span>
                  {opt.description && (
                    <span className="composer-option-desc">{opt.description}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}
        <input
          type="text"
          className="composer-takeover-input"
          value={answer}
          disabled={busy}
          autoFocus={options.length === 0}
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
      <div className="composer-row">
        <span className="composer-takeover-hint">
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
    </div>
  );
}
