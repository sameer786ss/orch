import { useCallback, useEffect, useRef, type RefObject } from "react";

const AUTO_PIN_PX = 24;

export function usePinnedScroll<T extends HTMLElement>({
  active,
  observeMutations = false,
  observeContainer,
  onScrollDistance,
}: {
  active: boolean;
  observeMutations?: boolean;
  observeContainer?: HTMLElement | null;
  onScrollDistance?: (pinned: boolean, distFromBottom: number) => void;
}) {
  const ref = useRef<T>(null);
  const pinnedRef = useRef(true);
  const lastScrollTopRef = useRef(0);

  const scrollToBottom = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;
    pinnedRef.current = true;
    onScrollDistance?.(true, 0);
  }, [onScrollDistance]);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (el.scrollTop < lastScrollTopRef.current - 1 && distFromBottom > 4) {
      pinnedRef.current = false;
    } else if (distFromBottom <= AUTO_PIN_PX) {
      pinnedRef.current = true;
    }
    lastScrollTopRef.current = el.scrollTop;
    onScrollDistance?.(pinnedRef.current, distFromBottom);
  }, [onScrollDistance]);

  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    pinnedRef.current = true;
    el.scrollTop = el.scrollHeight;
    lastScrollTopRef.current = el.scrollTop;

    let rafId = 0;
    const sync = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        const node = ref.current;
        if (!node || !pinnedRef.current) return;
        node.scrollTop = node.scrollHeight;
        lastScrollTopRef.current = node.scrollTop;
      });
    };

    const resizeTarget = observeContainer ?? el;
    const resizeObserver = new ResizeObserver(sync);
    resizeObserver.observe(resizeTarget);

    let mutationObserver: MutationObserver | null = null;
    if (observeMutations) {
      mutationObserver = new MutationObserver(sync);
      mutationObserver.observe(el, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["style"],
      });
    }

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      mutationObserver?.disconnect();
    };
  }, [active, observeMutations, observeContainer]);

  return {
    ref: ref as RefObject<T | null>,
    pinnedRef,
    onScroll,
    scrollToBottom,
  };
}
