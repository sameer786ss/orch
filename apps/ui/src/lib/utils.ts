import { useState, useRef, useEffect, useSyncExternalStore } from "react";
import type { AuthUserDto } from "@orch/api-client";
import {
  formatBudgetResetDate,
  formatDurationSeconds,
  formatRelativeTime,
  formatTokens,
  formatUsd,
  toRelativeWorkspacePath,
} from "@orch/api-client/core";

export type DocumentArtifactKind = "pdf" | "docx" | "xlsx" | "pptx";

export {
  formatBudgetResetDate,
  formatDurationSeconds,
  formatRelativeTime,
  formatTokens,
  formatUsd,
  toRelativeWorkspacePath,
};

export function cx(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export function titleCase(value: string): string {
  return value ? value.charAt(0).toUpperCase() + value.slice(1) : value;
}

export function isSafeExternalHref(href: string): boolean {
  try {
    const parsed = new URL(href);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

const overlayListeners = new Set<() => void>();
let bodyPortalObserver: MutationObserver | null = null;

export function notifyOverlayChange(): void {
  for (const cb of overlayListeners) cb();
}

export function subscribeOverlays(cb: () => void): () => void {
  overlayListeners.add(cb);
  if (!bodyPortalObserver && typeof document !== "undefined" && document.body) {
    bodyPortalObserver = new MutationObserver(notifyOverlayChange);
    bodyPortalObserver.observe(document.body, { childList: true });
  }
  return () => {
    overlayListeners.delete(cb);
    if (overlayListeners.size === 0 && bodyPortalObserver) {
      bodyPortalObserver.disconnect();
      bodyPortalObserver = null;
    }
  };
}

export function hasOpenOverlay(): boolean {
  return Boolean(
    document.querySelector(
      "dialog[open], [data-radix-menu-content], [data-radix-popper-content-wrapper], [popover]:popover-open",
    ),
  );
}

export function newId(): string {
  return crypto.randomUUID();
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  if (typeof e === "object" && e !== null) {
    const obj = e as { error?: unknown; message?: unknown };
    if (typeof obj.error === "string" && obj.error) return obj.error;
    if (typeof obj.error === "object" && obj.error !== null) {
      const nested = (obj.error as { message?: unknown }).message;
      if (typeof nested === "string" && nested) return nested;
    }
    if (typeof obj.message === "string" && obj.message) return obj.message;
  }
  if (typeof e === "string" && e) return e;
  return "Unexpected error";
}

export interface UserDisplay {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  initial: string;
}

export function toUserDisplay(user: AuthUserDto): UserDisplay {
  const display = user.displayName?.trim() || user.email?.split("@")[0] || "You";
  const initial = (display[0] || user.email?.[0] || "?").toUpperCase();
  return {
    id: user.id,
    email: user.email ?? null,
    displayName: display,
    avatarUrl: user.photoUrl ?? null,
    initial,
  };
}

export function splitPathParts(pathStr: string): string[] {
  if (!pathStr) return [];
  return pathStr.replace(/\\/g, "/").split("/").filter(Boolean);
}

export function getDirname(pathStr: string): string {
  if (!pathStr) return "";
  const clean = pathStr.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  if (idx === -1) return ".";
  if (idx === 0) return "/";
  return clean.slice(0, idx);
}

export function looksLikePath(value: string): boolean {
  return /[\\/]/.test(value) || /\.[a-zA-Z0-9]+$/.test(value);
}

const MENTION_PATTERN = "@\\[([^\\]]+)\\](#L\\d+(?:-\\d+)?)?|@([^\\s@,;:!?#]+)(#L\\d+(?:-\\d+)?)?";

export function createMentionRegex(): RegExp {
  return new RegExp(MENTION_PATTERN, "g");
}

export function useCopy(text: string, resetMs = 2000) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const copy = () => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(false), resetMs);
      },
      () => setCopied(false),
    );
  };

  return { copied, copy };
}

let tickNow = Date.now();
let tickTimer: number | null = null;
const tickListeners = new Set<() => void>();

function notifyTick() {
  if (document.hidden) return;
  tickNow = Date.now();
  for (const cb of tickListeners) cb();
}

function subscribeTick(cb: () => void): () => void {
  tickListeners.add(cb);
  if (tickTimer === null) {
    tickNow = Date.now();
    tickTimer = window.setInterval(notifyTick, 1000);
  }
  return () => {
    tickListeners.delete(cb);
    if (tickListeners.size === 0 && tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  };
}

export function useClockNow(active: boolean, bucketMs = 1000): number {
  return useSyncExternalStore(
    (cb) => (active ? subscribeTick(cb) : () => {}),
    () => (active ? Math.floor(tickNow / bucketMs) * bucketMs : 0),
  );
}

export function useLiveDurationMs(
  active: boolean,
  startedAt: number,
  durationMs?: number | null,
): number | null {
  const now = useClockNow(active);
  if (!active) return durationMs ?? null;
  return Math.max(0, (now || Date.now()) - startedAt);
}
