import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { MOTION_FAST } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { Button } from "../ui/Button";
import { Codicon } from "../ui/Codicon";
import { Message } from "./Message";

const NEAR_BOTTOM_PX = 100;

export function MessageList() {
  const currentSessionId = useChatStore((s) => s.currentSessionId);
  const messages = useChatStore((s) => s.messages);
  const optimisticUser = useChatStore((s) => s.optimisticUser);
  const activeTurn = useChatStore((s) => s.activeTurn);
  const streaming = useChatStore((s) => s.streaming);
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
  const lastOptimisticId = useRef<string | null>(null);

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
    const observer = new ResizeObserver(() => {
      const el = ref.current;
      if (!el || prevHeight.current > 0 || !pinned.current) return;
      el.scrollTop = el.scrollHeight;
      lastScrollTop.current = el.scrollTop;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, []);

  const activeRev = activeTurn?.rev ?? -1;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (lastSessionId.current !== currentSessionId) {
      lastSessionId.current = currentSessionId;
      lastCommittedCount.current = 0;
      prevHeight.current = 0;
      lastOptimisticId.current = null;
      pinned.current = true;
    }

    const delta = messages.length - lastCommittedCount.current;
    lastCommittedCount.current = messages.length;

    if (delta > 0 && !pinned.current && prevHeight.current > 0) {
      el.scrollTop += el.scrollHeight - prevHeight.current;
      lastScrollTop.current = el.scrollTop;
      prevHeight.current = 0;
      return;
    }
    prevHeight.current = 0;

    const optId = optimisticUser?.id ?? null;
    const newOptimistic = optId !== null && optId !== lastOptimisticId.current;
    lastOptimisticId.current = optId;

    const userJustSent =
      newOptimistic ||
      (delta > 0 &&
        (messages[messages.length - 1]?.role === "user" || messages[messages.length - 2]?.role === "user"));
    if (userJustSent && streaming) {
      pinToBottom();
      return;
    }
    if (pinned.current) {
      pinToBottom();
    } else if (streaming) {
      setShowJump(true);
    }
  }, [currentSessionId, messages, optimisticUser, activeRev, streaming, pinToBottom]);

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
                  if (ref.current) prevHeight.current = ref.current.scrollHeight;
                  void loadEarlier();
                }}
              >
                {loadingEarlier && <span className="spinner" />}
                <span>{loadingEarlier ? "Loading earlier…" : "Load earlier messages"}</span>
              </Button>
            </div>
          )}
          {messages.map((message) => (
            <Message key={message.id} message={message} />
          ))}
          {optimisticUser && <Message key={optimisticUser.id} message={optimisticUser} />}
          {activeTurn && <Message key={activeTurn.message.id} message={activeTurn.message} />}
        </div>
      </div>
      <AnimatePresence>
        {showJump && (
          <motion.button
            type="button"
            className="chat-jump"
            aria-label="Scroll to latest message"
            onClick={pinToBottom}
            initial={{ opacity: 0, y: 8, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.94 }}
            transition={MOTION_FAST}
            whileTap={{ scale: 0.94 }}
          >
            <Codicon name="arrow-down" />
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  );
}
