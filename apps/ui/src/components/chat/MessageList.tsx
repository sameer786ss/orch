import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { TimelineBlockDto } from "@orch/api-client";
import { isRunActive, useChatStore } from "../../lib/store";
import { Icon } from "../ui/Icon";
import { CenterSpinner, Orbit, ShimmerText } from "../ui/Shimmer";
import {
  CompactionBlockView,
  CopyAction,
  ResponseBlockView,
  UserBlockView,
  WorkedBlockView,
} from "./Message";
import { usePinnedScroll } from "./usePinnedScroll";

const NEAR_BOTTOM_PX = 48;

type RenderTurn =
  | { kind: "user"; key: string; block: Extract<TimelineBlockDto, { kind: "user" }> }
  | { kind: "bot"; key: string; blocks: TimelineBlockDto[]; pending: boolean };

function BotTurnView({
  turn,
  turnRunning,
  lastGlobalBlockId,
  stopped,
}: {
  turn: Extract<RenderTurn, { kind: "bot" }>;
  turnRunning: boolean;
  lastGlobalBlockId: string | null;
  stopped: boolean;
}) {
  const turnCopyText =
    turn.blocks
      .filter((b): b is Extract<TimelineBlockDto, { kind: "response" }> => b.kind === "response")
      .map((b) => b.text.trim())
      .filter(Boolean)
      .join("\n\n") || undefined;
  const hasNonCompaction = turn.blocks.some((b) => b.kind !== "compaction");
  const lastBlockInTurn = turn.blocks[turn.blocks.length - 1];
  const showTurnActions = !turnRunning && !turn.pending && (Boolean(turnCopyText) || hasNonCompaction);

  return (
    <div className="msg-bot">
      {turn.blocks.map((block) => {
        switch (block.kind) {
          case "worked":
            return (
              <WorkedBlockView
                key={block.id}
                block={block}
                stopped={block.id === lastGlobalBlockId && !turnRunning && stopped}
              />
            );
          case "response":
            return <ResponseBlockView key={block.id} block={block} />;
          case "compaction":
            return <CompactionBlockView key={block.id} block={block} />;
          default:
            return null;
        }
      })}
      {turn.pending && (
        <div className="work work-pending">
          <div className="disclosure" data-live="true" role="status">
            <Orbit />
            <ShimmerText>Working</ShimmerText>
          </div>
        </div>
      )}
      {showTurnActions && (
        <CopyAction
          text={turnCopyText}
          startedAt={lastBlockInTurn?.finishedAt ?? lastBlockInTurn?.startedAt}
        />
      )}
    </div>
  );
}

export function MessageList() {
  const activeRun = useChatStore((s) => s.activeRun);
  const blocks = useChatStore((s) => s.blocks);
  const loadingThread = useChatStore((s) => s.loadingThread);

  const running = isRunActive(activeRun);
  const stopped = activeRun?.status === "cancelled";

  const lastBlock = blocks[blocks.length - 1] ?? null;
  const showPendingThinking =
    running &&
    (!lastBlock ||
      lastBlock.kind === "user" ||
      (lastBlock.kind === "response" && lastBlock.finishedAt != null) ||
      (lastBlock.kind === "worked" && lastBlock.finishedAt != null) ||
      (lastBlock.kind === "compaction" && lastBlock.finishedAt != null));

  const [innerEl, setInnerEl] = useState<HTMLDivElement | null>(null);
  const [showJump, setShowJump] = useState(false);
  const lastBlockCount = useRef(0);

  const onScrollDistance = useCallback((isPinned: boolean, distFromBottom: number) => {
    const nextJump = !isPinned && distFromBottom > NEAR_BOTTOM_PX;
    setShowJump((prev) => (prev === nextJump ? prev : nextJump));
  }, []);

  const { ref, pinnedRef, onScroll, scrollToBottom } = usePinnedScroll<HTMLDivElement>({
    active: Boolean(innerEl),
    observeContainer: innerEl,
    onScrollDistance,
  });

  useLayoutEffect(() => {
    const delta = blocks.length - lastBlockCount.current;
    lastBlockCount.current = blocks.length;
    const userJustSent = delta > 0 && lastBlock?.kind === "user";

    if ((userJustSent && running) || pinnedRef.current) {
      scrollToBottom();
    }
  }, [blocks.length, lastBlock?.kind, running, pinnedRef, scrollToBottom]);

  const turns = useMemo<RenderTurn[]>(() => {
    const out: RenderTurn[] = [];
    for (const block of blocks) {
      if (block.kind === "user") {
        out.push({ kind: "user", key: block.id, block });
        continue;
      }
      const prev = out[out.length - 1];
      if (prev && prev.kind === "bot") {
        prev.blocks.push(block);
      } else {
        out.push({ kind: "bot", key: block.id, blocks: [block], pending: false });
      }
    }
    if (showPendingThinking) {
      const prev = out[out.length - 1];
      if (prev && prev.kind === "bot") {
        prev.pending = true;
      } else {
        out.push({ kind: "bot", key: "pending-working", blocks: [], pending: true });
      }
    }
    return out;
  }, [blocks, showPendingThinking]);

  if (loadingThread && blocks.length === 0) {
    return (
      <div className="chat-body">
        <CenterSpinner label="Loading thread" />
      </div>
    );
  }

  return (
    <div className="chat-body">
      <div className="chat-scroll" ref={ref} onScroll={onScroll}>
        <div className="chat-inner" ref={setInnerEl}>
          {turns.map((turn, turnIdx) =>
            turn.kind === "user" ? (
              <UserBlockView key={turn.key} block={turn.block} />
            ) : (
              <BotTurnView
                key={turn.key}
                turn={turn}
                turnRunning={turnIdx === turns.length - 1 && running}
                lastGlobalBlockId={lastBlock?.id ?? null}
                stopped={stopped}
              />
            ),
          )}
        </div>
      </div>

      {showJump && (
        <button
          type="button"
          className="chat-jump"
          aria-label="Scroll to latest message"
          onClick={scrollToBottom}
        >
          <Icon name="arrow-down" />
        </button>
      )}
    </div>
  );
}
