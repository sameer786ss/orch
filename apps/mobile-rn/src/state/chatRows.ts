import type {
  AttachmentInputDto,
  InteractionDto,
  RunStatus,
  TimelineBlockDto,
  WorkedItemDto,
} from "@orch/api-client";

export type ChatRow =
  | {
      kind: "user";
      key: string;
      text: string;
      attachments: AttachmentInputDto[];
      ts?: number;
    }
  | {
      kind: "work";
      key: string;
      items: WorkedItemDto[];
      stopped: boolean;
      live: boolean;
      startedAt: number;
      finishedAt?: number | null;
      durationMs?: number | null;
    }
  | {
      kind: "text";
      key: string;
      text: string;
      live: boolean;
    }
  | {
      kind: "compaction";
      key: string;
      block: Extract<TimelineBlockDto, { kind: "compaction" }>;
    }
  | {
      kind: "pending";
      key: string;
      label: string;
    }
  | {
      kind: "notice";
      key: string;
      text: string;
      isError: boolean;
    }
  | {
      kind: "copy";
      key: string;
      text: string;
      ts?: number;
    }
  | {
      kind: "approval";
      key: string;
      interaction: Extract<InteractionDto, { kind: "approval" }>;
    }
  | {
      kind: "question";
      key: string;
      interaction: Extract<InteractionDto, { kind: "question" }>;
    };

type Turn =
  | { type: "user"; key: string; block: Extract<TimelineBlockDto, { kind: "user" }> }
  | {
      type: "bot";
      key: string;
      blocks: Array<Exclude<TimelineBlockDto, { kind: "user" }>>;
      pending: boolean;
    };

export function rowsOfTimeline(
  blocks: TimelineBlockDto[],
  pendingInteractions: InteractionDto[],
  runStatus: RunStatus | null | undefined,
  errorMessage: string | null | undefined,
): ChatRow[] {
  const running = runStatus === "running" || runStatus === "waiting_interaction";
  const cancelled = runStatus === "cancelled";
  const lastBlock = blocks[blocks.length - 1];
  const showPending =
    running &&
    (!lastBlock ||
      lastBlock.kind === "user" ||
      lastBlock.finishedAt != null);

  const turns: Turn[] = [];
  for (const block of blocks) {
    if (block.kind === "user") {
      turns.push({ type: "user", key: block.id, block });
      continue;
    }
    const prev = turns[turns.length - 1];
    if (prev && prev.type === "bot") {
      prev.blocks.push(block);
    } else {
      turns.push({ type: "bot", key: block.id, blocks: [block], pending: false });
    }
  }

  if (showPending) {
    const prev = turns[turns.length - 1];
    if (prev && prev.type === "bot") {
      prev.pending = true;
    } else {
      turns.push({ type: "bot", key: "pending:work", blocks: [], pending: true });
    }
  }

  const rows: ChatRow[] = [];
  turns.forEach((turn, turnIdx) => {
    if (turn.type === "user") {
      rows.push({
        kind: "user",
        key: turn.block.id,
        text: turn.block.text,
        attachments: turn.block.attachments ?? [],
        ts: turn.block.startedAt,
      });
      return;
    }

    const isLastTurn = turnIdx === turns.length - 1;
    const turnRunning = isLastTurn && running;
    const visibleBlocks = turn.blocks.filter((b) => {
      if (b.kind === "worked") return b.items.length > 0 || (turnRunning && b.finishedAt == null);
      if (b.kind === "response") return b.text.trim().length > 0 || (turnRunning && b.finishedAt == null);
      return true;
    });
    const lastVisibleBlock = visibleBlocks[visibleBlocks.length - 1];
    let hasVisibleNonCompaction = false;

    for (const block of turn.blocks) {
      if (block.kind === "worked") {
        const live = turnRunning && block.finishedAt == null;
        const stopped =
          isLastTurn && block.id === lastVisibleBlock?.id && !running && cancelled;
        if (block.items.length > 0 || live || stopped) {
          hasVisibleNonCompaction = true;
          const durationMs =
            block.finishedAt != null
              ? (block.durationMs ?? Math.max(0, block.finishedAt - block.startedAt))
              : null;
          rows.push({
            kind: "work",
            key: block.id,
            items: block.items,
            stopped,
            live,
            startedAt: block.startedAt,
            finishedAt: block.finishedAt,
            durationMs,
          });
        }
      } else if (block.kind === "response") {
        const live = turnRunning && block.finishedAt == null;
        if (block.text.trim().length > 0 || live) {
          hasVisibleNonCompaction = true;
          rows.push({
            kind: "text",
            key: block.id,
            text: block.text,
            live,
          });
        }
      } else if (block.kind === "compaction") {
        rows.push({
          kind: "compaction",
          key: block.id,
          block,
        });
      }
    }

    if (turn.pending) {
      rows.push({
        kind: "pending",
        key: "pending:work",
        label: "Working",
      });
    }

    const turnCopyText = turn.blocks
      .filter((b): b is Extract<TimelineBlockDto, { kind: "response" }> => b.kind === "response")
      .map((b) => b.text.trim())
      .filter(Boolean)
      .join("\n\n");

    const showTurnActions =
      !turnRunning && !turn.pending && (turnCopyText.length > 0 || hasVisibleNonCompaction);
    if (showTurnActions) {
      rows.push({
        kind: "copy",
        key: `${turn.key}:copy`,
        text: turnCopyText,
        ts: lastVisibleBlock ? (lastVisibleBlock.finishedAt ?? lastVisibleBlock.startedAt) : undefined,
      });
    }
  });

  if (errorMessage && errorMessage.trim()) {
    rows.push({
      kind: "notice",
      key: "run:error",
      text: errorMessage,
      isError: true,
    });
  }

  for (const interaction of pendingInteractions) {
    if (interaction.kind === "approval") {
      rows.push({ kind: "approval", key: interaction.id, interaction });
    } else {
      rows.push({ kind: "question", key: interaction.id, interaction });
    }
  }

  return rows;
}
