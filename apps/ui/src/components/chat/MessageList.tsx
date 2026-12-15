import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MastraDBMessage } from "@mastra/client-js";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { MOTION_FAST } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { Attachment } from "../common/Attachment";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { InlineApprovalCard, InlineSuspensionCard } from "./InlinePrompts";
import { AssistantTurn, UserMessage, WorkRun } from "./Message";
import { renderTextWithMentions } from "./Markdown";

const NEAR_BOTTOM_PX = 100;

interface RawQueuedFilePart {
  type: "file";
  data?: string;
  mediaType?: string;
  mimeType?: string;
  filename?: string;
}

type DisplayEntry =
  | { kind: "user"; id: string; message: MastraDBMessage }
  | { kind: "assistant-turn"; id: string; messages: MastraDBMessage[]; containsActive: boolean };

function queuedFileSrc(part: RawQueuedFilePart): string | undefined {
  if (!part.data) return undefined;
  if (part.data.startsWith("data:") || part.data.startsWith("blob:") || part.data.startsWith("http")) {
    return part.data;
  }
  const mime = part.mediaType ?? part.mimeType ?? "application/octet-stream";
  return `data:${mime};base64,${part.data}`;
}

export function MessageList() {
  const currentSessionId = useChatStore((s) => s.currentSessionId);
  const messages = useChatStore((s) => s.messages);
  const activeMessage = useChatStore((s) => s.activeMessage);
  const queuedMessages = useChatStore((s) => s.queuedMessages);
  const pendingApprovals = useChatStore((s) => s.pendingApprovals);
  const pendingSuspensions = useChatStore((s) => s.pendingSuspensions);
  const streaming = useChatStore((s) => s.streaming);
  const stopped = useChatStore((s) => s.stopped);
  const notice = useChatStore((s) => s.notice);
  const turnError = useChatStore((s) => s.turnError);
  const hasMore = useChatStore((s) => s.hasMoreMessages);
  const loadingEarlier = useChatStore((s) => s.loadingEarlierMessages);
  const loadEarlier = useChatStore((s) => s.loadEarlierMessages);

  const activeId = activeMessage?.id ?? null;

  const displayMessages = useMemo(() => {
    if (!activeMessage) return messages;
    if (messages.some((msg) => msg.id === activeMessage.id)) {
      return messages.map((msg) => (msg.id === activeMessage.id ? activeMessage : msg));
    }
    return [...messages, activeMessage];
  }, [messages, activeMessage]);

  const displayEntries = useMemo<DisplayEntry[]>(() => {
    const entries: DisplayEntry[] = [];
    for (const msg of displayMessages) {
      if (msg.role === "user") {
        entries.push({ kind: "user", id: msg.id, message: msg });
        continue;
      }
      if (msg.role !== "assistant") continue;
      const isActive = activeId !== null && msg.id === activeId;
      const prev = entries[entries.length - 1];
      if (prev && prev.kind === "assistant-turn") {
        prev.messages.push(msg);
        if (isActive) prev.containsActive = true;
      } else {
        entries.push({
          kind: "assistant-turn",
          id: msg.id,
          messages: [msg],
          containsActive: isActive,
        });
      }
    }
    return entries;
  }, [displayMessages, activeId]);

  const lastEntry = displayEntries[displayEntries.length - 1] ?? null;
  const showPendingTurn =
    (streaming || Boolean(notice) || Boolean(turnError) || stopped) &&
    (!lastEntry || lastEntry.kind === "user");

  const ref = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [showJump, setShowJump] = useState(false);
  const pinned = useRef(true);
  const lastScrollTop = useRef(0);
  const lastSessionId = useRef(currentSessionId);
  const lastCommittedCount = useRef(0);
  const prevHeight = useRef(0);
  const prevScrollTop = useRef(0);
  const lastQueuedCount = useRef(0);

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
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    if (atBottom) {
      pinned.current = true;
    } else if (el.scrollTop < lastScrollTop.current - 2) {
      pinned.current = false;
    }
    lastScrollTop.current = el.scrollTop;
    const nextJump = !pinned.current && !atBottom;
    setShowJump((prev) => (prev === nextJump ? prev : nextJump));
  }, []);

  useEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    let rafId = 0;
    const observer = new ResizeObserver(() => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const el = ref.current;
        if (!el || prevHeight.current > 0 || !pinned.current) return;
        el.scrollTop = el.scrollHeight;
        lastScrollTop.current = el.scrollTop;
      });
    });
    observer.observe(inner);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (lastSessionId.current !== currentSessionId) {
      lastSessionId.current = currentSessionId;
      lastCommittedCount.current = 0;
      prevHeight.current = 0;
      prevScrollTop.current = 0;
      lastQueuedCount.current = 0;
      pinned.current = true;
    }

    const delta = messages.length - lastCommittedCount.current;
    lastCommittedCount.current = messages.length;

    if (delta > 0 && !pinned.current && prevHeight.current > 0) {
      el.scrollTop = prevScrollTop.current + (el.scrollHeight - prevHeight.current);
      lastScrollTop.current = el.scrollTop;
      prevHeight.current = 0;
      prevScrollTop.current = 0;
      return;
    }
    prevHeight.current = 0;
    prevScrollTop.current = 0;

    const newQueued = queuedMessages.length > lastQueuedCount.current;
    lastQueuedCount.current = queuedMessages.length;

    const userJustSent =
      newQueued || (delta > 0 && messages[messages.length - 1]?.role === "user");

    if (userJustSent && streaming) {
      pinToBottom();
      return;
    }
    if (pinned.current) {
      pinToBottom();
    } else if (streaming) {
      setShowJump(true);
    }
  }, [
    currentSessionId,
    messages,
    activeMessage?.id,
    queuedMessages.length,
    pendingApprovals.length,
    pendingSuspensions.length,
    streaming,
    pinToBottom,
  ]);

  return (
    <div className="chat-body">
      <div className="chat-scroll" ref={ref} onScroll={onScroll}>
        <div className="chat-inner" ref={innerRef}>
          {hasMore && (
            <div className="chat-more">
              <Button
                variant="subtle"
                size="sm"
                disabled={loadingEarlier}
                onClick={() => {
                  if (ref.current) {
                    prevHeight.current = ref.current.scrollHeight;
                    prevScrollTop.current = ref.current.scrollTop;
                  }
                  void loadEarlier();
                }}
              >
                {loadingEarlier && <span className="spinner" />}
                <span>{loadingEarlier ? "Loading earlier…" : "Load earlier messages"}</span>
              </Button>
            </div>
          )}
          {displayEntries.map((entry, idx) => {
            const isLast = idx === displayEntries.length - 1;
            if (entry.kind === "user") {
              return (
                <UserMessage
                  key={entry.id}
                  message={entry.message}
                  animate={isLast && entry.id.startsWith("opt-")}
                />
              );
            }
            const turnStreaming = streaming && (entry.containsActive || isLast);
            const showTurnMeta = entry.containsActive || isLast;
            return (
              <AssistantTurn
                key={entry.id}
                messages={entry.messages}
                streaming={turnStreaming}
                awaitingNextStep={turnStreaming && !entry.containsActive}
                stopped={showTurnMeta && !turnStreaming && stopped}
                notice={showTurnMeta ? notice : null}
                turnError={showTurnMeta ? turnError : null}
                animate={entry.containsActive}
              />
            );
          })}
          <AnimatePresence initial={false}>
            {showPendingTurn && (
              <m.div
                key="pending-assistant-turn"
                className="msg-bot"
                data-streaming={streaming || undefined}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -2 }}
                transition={MOTION_FAST}
              >
                {(streaming || stopped) && (
                  <WorkRun active={streaming} stopped={!streaming && stopped} items={[]} />
                )}
                {notice && (
                  <div className="alert" data-tone="warn" role="status">
                    <span>{notice}</span>
                  </div>
                )}
                {turnError && (
                  <div className="alert" role="alert">
                    <Codicon name="warning" aria-hidden="true" />
                    <span>{turnError}</span>
                  </div>
                )}
              </m.div>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {queuedMessages.map((item, idx) => {
              const files = item.parts.filter((p) => p.type === "file") as unknown as RawQueuedFilePart[];
              const positionLabel =
                queuedMessages.length > 1
                  ? item.status === "sending"
                    ? `Sending #${idx + 1}…`
                    : `Queued #${idx + 1}`
                  : item.status === "sending"
                    ? "Sending…"
                    : "Queued";
              return (
                <m.div
                  key={item.id}
                  className="msg-user"
                  initial={{ opacity: 0, y: 5 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={MOTION_FAST}
                >
                  {files.length > 0 && (
                    <div className="msg-files">
                      {files.map((f, i) => {
                        const mime = f.mediaType ?? f.mimeType ?? "";
                        const isImg = mime.startsWith("image/");
                        const name = f.filename || `attachment-${i + 1}`;
                        return (
                          <Attachment
                            key={`${name}-${i}`}
                            name={name}
                            isImage={isImg}
                            previewUrl={queuedFileSrc(f)}
                          />
                        );
                      })}
                    </div>
                  )}
                  {item.text && (
                    <div className="msg-bubble selectable">{renderTextWithMentions(item.text)}</div>
                  )}
                  <div className="msg-actions">
                    <span className="msg-time">{positionLabel}</span>
                  </div>
                </m.div>
              );
            })}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {pendingApprovals.map((approval) => (
              <InlineApprovalCard key={`approval:${approval.toolCallId}`} approval={approval} />
            ))}
            {pendingSuspensions.map((suspension) => (
              <InlineSuspensionCard key={`suspension:${suspension.toolCallId}`} suspension={suspension} />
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
