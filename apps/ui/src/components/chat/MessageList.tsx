import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TimelineBlockDto } from "@orch/api-client";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { MOTION_FAST } from "../../lib/motion";
import { isRunActive, useChatStore } from "../../lib/store";
import { Codicon } from "../ui/Codicon";
import { ShimmerBlock, ShimmerText } from "../ui/Shimmer";
import { InlineInteractionCard } from "./InlinePrompts";
import {
  CompactionBlockView,
  CopyAction,
  ResponseBlockView,
  UserBlockView,
  WorkedBlockView,
} from "./Message";

const AUTO_PIN_PX = 24;
const NEAR_BOTTOM_PX = 48;

export function MessageList() {
  const currentThreadId = useChatStore((s) => s.currentThreadId);
  const activeRun = useChatStore((s) => s.activeRun);
  const blocks = useChatStore((s) => s.blocks);
  const pendingInteractions = useChatStore((s) => s.pendingInteractions);
  const loadingThread = useChatStore((s) => s.loadingThread);

  const running = isRunActive(activeRun);
  const stopped = activeRun?.status === "cancelled";

  const lastBlock = blocks[blocks.length - 1] ?? null;
  const showPendingThinking =
    running &&
    (!lastBlock ||
      lastBlock.kind === "user" ||
      (lastBlock.kind === "response" && lastBlock.finishedAt != null) ||
      (lastBlock.kind === "compaction" && lastBlock.finishedAt != null));

  const ref = useRef<HTMLDivElement>(null);
  const [innerEl, setInnerEl] = useState<HTMLDivElement | null>(null);
  const [showJump, setShowJump] = useState(false);
  const pinned = useRef(true);
  const lastScrollTop = useRef(0);
  const lastThreadId = useRef(currentThreadId);
  const lastBlockCount = useRef(0);

  const pinToBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTop.current = el.scrollTop;
    pinned.current = true;
    setShowJump((prev) => (prev ? false : prev));
  }, []);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (el.scrollTop < lastScrollTop.current - 1 && distFromBottom > 4) {
      pinned.current = false;
    } else if (distFromBottom <= AUTO_PIN_PX) {
      pinned.current = true;
    }
    lastScrollTop.current = el.scrollTop;
    const nextJump = !pinned.current && distFromBottom > NEAR_BOTTOM_PX;
    setShowJump((prev) => (prev === nextJump ? prev : nextJump));
  }, []);

  useEffect(() => {
    if (!innerEl) return;
    let rafId = 0;
    const observer = new ResizeObserver(() => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const el = ref.current;
        if (!el || !pinned.current) return;
        el.scrollTop = el.scrollHeight;
        lastScrollTop.current = el.scrollTop;
      });
    });
    observer.observe(innerEl);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [innerEl]);

  useLayoutEffect(() => {
    if (lastThreadId.current !== currentThreadId) {
      lastThreadId.current = currentThreadId;
      lastBlockCount.current = 0;
      pinned.current = true;
    }
    const delta = blocks.length - lastBlockCount.current;
    lastBlockCount.current = blocks.length;
    const userJustSent = delta > 0 && lastBlock?.kind === "user";

    if ((userJustSent && running) || pinned.current) {
      pinToBottom();
    } else if (running) {
      setShowJump(true);
    }
  }, [
    currentThreadId,
    blocks.length,
    lastBlock?.kind,
    pendingInteractions.length,
    running,
    pinToBottom,
  ]);

  if (loadingThread && blocks.length === 0) {
    return (
      <div className="chat-body">
        <div className="chat-scroll">
          <div className="chat-inner chat-shimmer">
            <ShimmerBlock width="42%" height={18} label="Loading thread" />
            <ShimmerBlock width="78%" height={14} label="Loading messages" />
            <ShimmerBlock width="64%" height={14} label="Loading messages" />
          </div>
        </div>
      </div>
    );
  }

  type RenderTurn =
    | { kind: "user"; key: string; block: Extract<TimelineBlockDto, { kind: "user" }> }
    | { kind: "bot"; key: string; blocks: TimelineBlockDto[]; pending: boolean };

  const turns: RenderTurn[] = [];
  for (const block of blocks) {
    if (block.kind === "user") {
      turns.push({ kind: "user", key: block.id, block });
      continue;
    }
    const prev = turns[turns.length - 1];
    if (prev && prev.kind === "bot") {
      prev.blocks.push(block);
    } else {
      turns.push({ kind: "bot", key: block.id, blocks: [block], pending: false });
    }
  }
  if (showPendingThinking) {
    const prev = turns[turns.length - 1];
    if (prev && prev.kind === "bot") {
      prev.pending = true;
    } else {
      turns.push({ kind: "bot", key: "pending-working", blocks: [], pending: true });
    }
  }

  return (
    <div className="chat-body">
      <div className="chat-scroll" ref={ref} onScroll={onScroll}>
        <div className="chat-inner" ref={setInnerEl}>
          {turns.map((turn, turnIdx) => {
            if (turn.kind === "user") {
              return <UserBlockView key={turn.key} block={turn.block} />;
            }
            const isLastTurn = turnIdx === turns.length - 1;
            const turnRunning = isLastTurn && running;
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
              <div key={turn.key} className="msg-bot">
                {turn.blocks.map((block) => {
                  switch (block.kind) {
                    case "worked":
                      return (
                        <WorkedBlockView
                          key={block.id}
                          block={block}
                          stopped={block.id === lastBlock?.id && !running && stopped}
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
                  <m.div
                    key="pending-working"
                    className="work"
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={MOTION_FAST}
                  >
                    <div className="disclosure" data-live="true" role="status">
                      <ShimmerText>Working</ShimmerText>
                    </div>
                  </m.div>
                )}
                {showTurnActions && (
                  <CopyAction
                    text={turnCopyText}
                    startedAt={lastBlockInTurn?.finishedAt ?? lastBlockInTurn?.startedAt}
                  />
                )}
              </div>
            );
          })}

          <AnimatePresence initial={false}>
            {pendingInteractions.map((interaction) => (
              <InlineInteractionCard key={interaction.id} interaction={interaction} />
            ))}
          </AnimatePresence>
        </div>
      </div>

      <AnimatePresence>
        {showJump && (
          <m.button
            key="chat-jump"
            type="button"
            className="chat-jump"
            aria-label="Scroll to latest message"
            onClick={pinToBottom}
            initial={{ opacity: 0, y: 8, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.94 }}
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.95 }}
            transition={MOTION_FAST}
          >
            <Codicon name="arrow-down" />
          </m.button>
        )}
      </AnimatePresence>
    </div>
  );
}
