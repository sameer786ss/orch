import { useEffect, useState } from "react";
import type { ApprovalDecision, InteractionDto } from "@orch/api-client";
import * as m from "motion/react-m";
import { MOTION_FAST } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";

export function InlineApprovalCard({
  interaction,
}: {
  interaction: Extract<InteractionDto, { kind: "approval" }>;
}) {
  const respond = useChatStore((s) => s.respondInteraction);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setBusy(false);
  }, [interaction.id]);

  const act = async (decision: ApprovalDecision) => {
    if (busy) return;
    setBusy(true);
    try {
      await respond(interaction.id, { decision });
    } finally {
      setBusy(false);
    }
  };

  return (
    <m.div
      className="prompt-card"
      data-kind="approval"
      role="region"
      aria-label="Command approval"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={MOTION_FAST}
    >
      <div className="prompt-card-body">
        <div className="prompt-card-head">
          <Codicon name="terminal" />
          <strong className="prompt-card-title truncate">Run command</strong>
          {interaction.cwd && <span className="prompt-card-cwd truncate">{interaction.cwd}</span>}
        </div>
        <pre className="prompt-card-code selectable">{interaction.command}</pre>
      </div>
      <div className="prompt-card-foot">
        <span className="prompt-card-hint">Approve execution?</span>
        <span className="grow" />
        <Button size="sm" variant="subtle" disabled={busy} onClick={() => void act("deny")}>
          Deny
        </Button>
        <Button
          size="sm"
          variant="subtle"
          disabled={busy}
          onClick={() => void act("always_allow_command")}
        >
          Always allow
        </Button>
        <Button
          size="sm"
          variant="subtle"
          disabled={busy}
          onClick={() => void act("always_allow_workspace")}
        >
          Allow in workspace
        </Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void act("allow_once")}>
          Allow once
        </Button>
      </div>
    </m.div>
  );
}

export function InlineQuestionCard({
  interaction,
}: {
  interaction: Extract<InteractionDto, { kind: "question" }>;
}) {
  const respond = useChatStore((s) => s.respondInteraction);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAnswer("");
    setBusy(false);
  }, [interaction.id]);

  const submitAnswer = async (value: string) => {
    const trimmed = value.trim();
    if (busy || !trimmed) return;
    setBusy(true);
    try {
      await respond(interaction.id, { answer: trimmed });
    } finally {
      setBusy(false);
    }
  };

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
          <Codicon name="comment" />
          <strong className="prompt-card-title">Question</strong>
        </div>
        <div className="prompt-card-question selectable">{interaction.question}</div>
        {interaction.options.length > 0 && (
          <div className="prompt-options">
            {interaction.options.map((option) => (
              <button
                key={option}
                type="button"
                disabled={busy}
                className="prompt-option"
                onClick={() => void submitAnswer(option)}
              >
                <span className="prompt-option-row">
                  <span className="prompt-option-label">{option}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {interaction.allowFreeText && (
          <input
            type="text"
            className="prompt-card-input"
            value={answer}
            disabled={busy}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={
              interaction.options.length > 0
                ? "Or type a custom response…"
                : "Type your response…"
            }
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && answer.trim()) {
                e.preventDefault();
                void submitAnswer(answer);
              }
            }}
          />
        )}
      </div>
      {interaction.allowFreeText && (
        <div className="prompt-card-foot">
          <span className="prompt-card-hint">
            {interaction.options.length > 0
              ? "Click an option or type a reply"
              : "Press Enter to submit"}
          </span>
          <span className="grow" />
          <Button
            size="sm"
            variant="primary"
            disabled={busy || !answer.trim()}
            onClick={() => void submitAnswer(answer)}
          >
            Submit
          </Button>
        </div>
      )}
    </m.div>
  );
}

export function InlineInteractionCard({ interaction }: { interaction: InteractionDto }) {
  if (interaction.kind === "approval") {
    return <InlineApprovalCard interaction={interaction} />;
  }
  return <InlineQuestionCard interaction={interaction} />;
}
