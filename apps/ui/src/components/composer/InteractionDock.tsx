import { useEffect, useState } from "react";
import type { ApprovalDecision, InteractionDto } from "@orch/api-client";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { MOTION_FAST } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { LoadingSpinner } from "../ui/Shimmer";

function DockedApprovalCard({
  interaction,
}: {
  interaction: Extract<InteractionDto, { kind: "approval" }>;
}) {
  const respond = useChatStore((s) => s.respondInteraction);
  const [busyDecision, setBusyDecision] = useState<ApprovalDecision | null>(null);
  const busy = busyDecision !== null;

  useEffect(() => {
    setBusyDecision(null);
  }, [interaction.id]);

  const act = async (decision: ApprovalDecision) => {
    if (busy) return;
    setBusyDecision(decision);
    try {
      await respond(interaction.id, { decision });
    } finally {
      setBusyDecision(null);
    }
  };

  return (
    <m.div
      className="prompt-card"
      data-kind="approval"
      role="region"
      aria-label="Command approval"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={MOTION_FAST}
    >
      <div className="prompt-card-body">
        <div className="prompt-card-head">
          <span className="prompt-card-icon" aria-hidden="true">
            <Codicon name="terminal" />
          </span>
          <strong className="prompt-card-title truncate">Run command</strong>
          {interaction.cwd && (
            <span className="prompt-card-cwd truncate" title={interaction.cwd}>
              {interaction.cwd}
            </span>
          )}
        </div>
        <pre className="prompt-card-code selectable">
          <span className="prompt-card-sigil" aria-hidden="true">$</span>
          <code>{interaction.command}</code>
        </pre>
      </div>
      <div className="prompt-card-foot">
        <Button size="sm" variant="danger" disabled={busy} onClick={() => void act("deny")}>
          {busyDecision === "deny" && <LoadingSpinner />}
          <span>Deny</span>
        </Button>
        <div className="prompt-actions">
          <Menu>
            <MenuTrigger asChild>
              <Button size="sm" variant="subtle" disabled={busy}>
                {(busyDecision === "always_allow_workspace" || busyDecision === "always_allow_command") && (
                  <LoadingSpinner />
                )}
                <span>Always allow</span>
                <Codicon name="chevron-down" className="chevron" />
              </Button>
            </MenuTrigger>
            <MenuContent align="end" side="top">
              <MenuItem onSelect={() => void act("always_allow_workspace")}>
                <Codicon name="folder-opened" />
                <span className="row-label">In this workspace</span>
              </MenuItem>
              <MenuItem onSelect={() => void act("always_allow_command")}>
                <Codicon name="globe" />
                <span className="row-label">Across all workspaces</span>
              </MenuItem>
            </MenuContent>
          </Menu>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void act("allow_once")}>
            {busyDecision === "allow_once" && <LoadingSpinner />}
            <span>Allow once</span>
          </Button>
        </div>
      </div>
    </m.div>
  );
}

function DockedQuestionCard({
  interaction,
}: {
  interaction: Extract<InteractionDto, { kind: "question" }>;
}) {
  const respond = useChatStore((s) => s.respondInteraction);
  const [answer, setAnswer] = useState("");
  const [pendingAnswer, setPendingAnswer] = useState<string | null>(null);
  const busy = pendingAnswer !== null;

  useEffect(() => {
    setAnswer("");
    setPendingAnswer(null);
  }, [interaction.id]);

  const submitAnswer = async (value: string) => {
    const trimmed = value.trim();
    if (busy || !trimmed) return;
    setPendingAnswer(trimmed);
    try {
      await respond(interaction.id, { answer: trimmed });
    } finally {
      setPendingAnswer(null);
    }
  };

  const submittingCustom = pendingAnswer !== null && !interaction.options.includes(pendingAnswer);

  return (
    <m.div
      className="prompt-card"
      data-kind="ask"
      role="region"
      aria-label="Question prompt"
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={MOTION_FAST}
    >
      <div className="prompt-card-body">
        <div className="prompt-card-head">
          <span className="prompt-card-icon" aria-hidden="true">
            <Codicon name="comment" />
          </span>
          <strong className="prompt-card-title">Question</strong>
          <span className="prompt-card-meta">
            {interaction.options.length > 0 ? "Select an option" : "Reply required"}
          </span>
        </div>
        <div className="prompt-card-question selectable">{interaction.question}</div>
        {interaction.options.length > 0 && (
          <div className="prompt-options">
            {interaction.options.map((option, index) => {
              const selected = pendingAnswer === option;
              return (
                <button
                  key={option}
                  type="button"
                  disabled={busy}
                  className="prompt-option"
                  data-selected={selected || undefined}
                  onClick={() => void submitAnswer(option)}
                >
                  <span className="prompt-option-index">{index + 1}</span>
                  <span className="prompt-option-label">{option}</span>
                  <span className="prompt-option-end" aria-hidden="true">
                    {selected ? <LoadingSpinner /> : <Codicon name="chevron-right" className="prompt-option-arrow" />}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {interaction.allowFreeText && (
          <form
            className="prompt-reply"
            onSubmit={(e) => {
              e.preventDefault();
              void submitAnswer(answer);
            }}
          >
            <input
              type="text"
              className="field"
              value={answer}
              disabled={busy}
              onChange={(e) => setAnswer(e.target.value)}
              placeholder={
                interaction.options.length > 0
                  ? "Or type a custom response…"
                  : "Type your response…"
              }
            />
            <Button
              size="sm"
              variant="primary"
              type="submit"
              disabled={busy || !answer.trim()}
            >
              {submittingCustom ? <LoadingSpinner /> : <Codicon name="arrow-up" />}
              <span>Send</span>
            </Button>
          </form>
        )}
      </div>
    </m.div>
  );
}

export function InteractionDock({ interactions }: { interactions: InteractionDto[] }) {
  if (interactions.length === 0) return null;

  return (
    <div className="interaction-dock">
      <AnimatePresence initial={false}>
        {interactions.map((interaction) =>
          interaction.kind === "approval" ? (
            <DockedApprovalCard key={interaction.id} interaction={interaction} />
          ) : (
            <DockedQuestionCard key={interaction.id} interaction={interaction} />
          ),
        )}
      </AnimatePresence>
    </div>
  );
}
