import { useEffect, useState } from "react";
import type { ApprovalDecision, InteractionDto } from "@orch/api-client";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { MOTION_FAST } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { MOD } from "../shell/CommandPalette";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../ui/Menu";
import { useOverlayStore } from "../ui/overlay";
import { LoadingSpinner } from "../ui/Shimmer";

const CARD = { initial: { opacity: 0, y: 4 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -4 } };
const isEditable = (el: EventTarget | null) => el instanceof HTMLElement && Boolean(el.closest("input, textarea, [contenteditable='true']"));

function useHotkey(enabled: boolean, test: (e: KeyboardEvent) => boolean, run: (e: KeyboardEvent) => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (useOverlayStore.getState().count > 0 || !test(e)) return;
      e.preventDefault();
      run(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, test, run]);
}

function ApprovalCard({ interaction, primary }: { interaction: Extract<InteractionDto, { kind: "approval" }>; primary: boolean }) {
  const respond = useChatStore((s) => s.respondInteraction);
  const [busy, setBusy] = useState<ApprovalDecision | null>(null);

  useEffect(() => {
    setBusy(null);
  }, [interaction.id]);

  const act = async (decision: ApprovalDecision) => {
    if (busy) return;
    setBusy(decision);
    try {
      await respond(interaction.id, { decision });
    } finally {
      setBusy(null);
    }
  };

  useHotkey(primary && !busy, (e) => e.key === "Enter" && (e.metaKey || e.ctrlKey), () => void act("allow_once"));

  return (
    <m.div className="attn" data-kind="approval" role="region" aria-label="Command approval" {...CARD} transition={MOTION_FAST}>
      <div className="attn-head">
        <span className="attn-icon" aria-hidden="true">
          <Icon name="terminal" />
        </span>
        <span className="attn-titles">
          <strong>Run this command?</strong>
          {interaction.cwd && <span className="attn-sub truncate" title={interaction.cwd}>{interaction.cwd}</span>}
        </span>
      </div>
      <pre className="attn-code selectable">
        <span className="attn-sigil" aria-hidden="true">$</span>
        <code>{interaction.command}</code>
      </pre>
      <div className="attn-foot">
        <Button size="sm" variant="ghost" className="attn-deny" disabled={Boolean(busy)} onClick={() => void act("deny")}>
          {busy === "deny" && <LoadingSpinner />}
          <span>Deny</span>
        </Button>
        <span className="grow" />
        <Menu>
          <MenuTrigger asChild>
            <Button size="sm" variant="subtle" disabled={Boolean(busy)}>
              {(busy === "always_allow_workspace" || busy === "always_allow_command") && <LoadingSpinner />}
              <span>Always allow</span>
              <Icon name="chev-d" className="chevron" />
            </Button>
          </MenuTrigger>
          <MenuContent align="end" side="top">
            <MenuItem onSelect={() => void act("always_allow_workspace")}>
              <Icon name="folder" />
              <span className="row-label">In this workspace</span>
            </MenuItem>
            <MenuItem onSelect={() => void act("always_allow_command")}>
              <Icon name="globe" />
              <span className="row-label">Across all workspaces</span>
            </MenuItem>
          </MenuContent>
        </Menu>
        <Button size="sm" variant="primary" disabled={Boolean(busy)} onClick={() => void act("allow_once")}>
          {busy === "allow_once" && <LoadingSpinner />}
          <span>Allow once</span>
          {primary && <kbd>{MOD}↵</kbd>}
        </Button>
      </div>
    </m.div>
  );
}

function QuestionCard({ interaction, primary }: { interaction: Extract<InteractionDto, { kind: "question" }>; primary: boolean }) {
  const respond = useChatStore((s) => s.respondInteraction);
  const [answer, setAnswer] = useState("");
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    setAnswer("");
    setPending(null);
  }, [interaction.id]);

  const submit = async (value: string) => {
    const trimmed = value.trim();
    if (pending !== null || !trimmed) return;
    setPending(trimmed);
    try {
      await respond(interaction.id, { answer: trimmed });
    } finally {
      setPending(null);
    }
  };

  const options = interaction.options;
  useHotkey(
    primary && pending === null && options.length > 0,
    (e) => !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable(e.target) && /^[1-9]$/.test(e.key) && Number(e.key) <= options.length,
    (e) => void submit(options[Number(e.key) - 1]!),
  );

  return (
    <m.div className="attn" data-kind="question" role="region" aria-label="Question" {...CARD} transition={MOTION_FAST}>
      <div className="attn-head">
        <span className="attn-icon" aria-hidden="true">
          <Icon name="comment" />
        </span>
        <span className="attn-titles">
          <strong>Orch has a question</strong>
          <span className="attn-sub">{options.length > 0 ? "Pick an option or write your own" : "Reply to continue"}</span>
        </span>
      </div>
      <p className="attn-question selectable">{interaction.question}</p>
      {options.length > 0 && (
        <div className="attn-options">
          {options.map((option, index) => (
            <button key={option} type="button" disabled={pending !== null} className="attn-option" data-selected={pending === option || undefined} onClick={() => void submit(option)}>
              <kbd>{index + 1}</kbd>
              <span className="row-label">{option}</span>
              {pending === option ? <LoadingSpinner /> : <Icon name="arrow-r" className="attn-arrow" />}
            </button>
          ))}
        </div>
      )}
      {interaction.allowFreeText && (
        <form
          className="attn-reply"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(answer);
          }}
        >
          <input
            type="text"
            className="field"
            value={answer}
            disabled={pending !== null}
            onChange={(e) => setAnswer(e.target.value)}
            placeholder={options.length > 0 ? "Or type a different answer…" : "Type your answer…"}
          />
          <Button size="sm" variant="primary" type="submit" disabled={pending !== null || !answer.trim()}>
            {pending !== null && !options.includes(pending) ? <LoadingSpinner /> : <Icon name="arrow-up" />}
            <span>Send</span>
          </Button>
        </form>
      )}
    </m.div>
  );
}

export function InteractionDock({ interactions }: { interactions: InteractionDto[] }) {
  if (interactions.length === 0) return null;
  return (
    <div className="attn-dock">
      <AnimatePresence initial={false}>
        {interactions.map((interaction, i) =>
          interaction.kind === "approval" ? (
            <ApprovalCard key={interaction.id} interaction={interaction} primary={i === 0} />
          ) : (
            <QuestionCard key={interaction.id} interaction={interaction} primary={i === 0} />
          ),
        )}
      </AnimatePresence>
    </div>
  );
}
