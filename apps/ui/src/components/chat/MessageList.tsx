import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { MOTION_FAST } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Message } from "./Message";
import { renderTextWithMentions } from "./Markdown";

const NEAR_BOTTOM_PX = 100;

export function MessageList() {
  const currentSessionId = useChatStore((s) => s.currentSessionId);
  const messages = useChatStore((s) => s.messages);
  const activeMessage = useChatStore((s) => s.activeMessage);
  const activeRev = useChatStore((s) => s.activeRev);
  const queuedSteers = useChatStore((s) => s.queuedSteers);
  const streaming = useChatStore((s) => s.streaming);
  const stopped = useChatStore((s) => s.stopped);
  const notice = useChatStore((s) => s.notice);
  const turnError = useChatStore((s) => s.turnError);
  const hasMore = useChatStore((s) => s.hasMoreMessages);
  const loadingEarlier = useChatStore((s) => s.loadingEarlierMessages);
  const loadEarlier = useChatStore((s) => s.loadEarlierMessages);

  const ref = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [showJump, setShowJump] = useState(false);
  const pinned = useRef(true);
  const lastScrollTop = useRef(0);
  const lastSessionId = useRef(currentSessionId);
  const lastCommittedCount = useRef(0);
  const prevHeight = useRef(0);
  const prevScrollTop = useRef(0);
  const lastSteerCount = useRef(0);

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
      lastSteerCount.current = 0;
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

    const newSteer = queuedSteers.length > lastSteerCount.current;
    lastSteerCount.current = queuedSteers.length;

    const userJustSent =
      newSteer || (delta > 0 && messages[messages.length - 1]?.role === "user");

    if (userJustSent && streaming) {
      pinToBottom();
      return;
    }
    if (pinned.current) {
      pinToBottom();
    } else if (streaming) {
      setShowJump(true);
    }
  }, [currentSessionId, messages, activeRev, queuedSteers.length, streaming, pinToBottom]);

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
          {messages.map((message, idx) => {
            const isLast = !activeMessage && idx === messages.length - 1;
            return (
              <Message
                key={message.id}
                message={message}
                streaming={isLast && streaming && !activeMessage}
                stopped={isLast && stopped}
                notice={isLast && !activeMessage ? notice : null}
                turnError={isLast && !activeMessage ? turnError : null}
              />
            );
          })}
          {activeMessage && (
            <Message
              key={`live-${activeMessage.id}-${activeRev}`}
              message={activeMessage}
              streaming={streaming}
              stopped={stopped}
              notice={notice}
              turnError={turnError}
              animate
            />
          )}
          {queuedSteers.map((steerText, idx) => (
            <m.div
              key={`queued-${idx}-${steerText.slice(0, 24)}`}
              className="msg-user"
              initial={{ opacity: 0, y: 5 }}
              animate={{ opacity: 1, y: 0 }}
              transition={MOTION_FAST}
            >
              <div className="msg-bubble selectable">{renderTextWithMentions(steerText)}</div>
              <div className="msg-actions">
                <span className="msg-time">Queued</span>
              </div>
            </m.div>
          ))}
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
