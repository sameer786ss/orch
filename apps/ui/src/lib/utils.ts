import { useState, useRef, useEffect, useSyncExternalStore } from "react";
import type { AuthUserDto } from "@orch/api-client";

export type DocumentArtifactKind = "pdf" | "docx" | "xlsx" | "pptx";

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

export function formatRelativeTime(ts?: number | string): string {
  if (!ts) return "";
  const ms = typeof ts === "string" ? Date.parse(ts) : ts < 1e12 ? ts * 1000 : ts;
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86_400)}d`;
}

export function formatBudgetResetDate(monthStart: string): string {
  const [yearRaw, monthRaw] = monthStart.split("-");
  const year = Number.parseInt(yearRaw || "", 10);
  const month = Number.parseInt(monthRaw || "", 10);
  if (!Number.isFinite(year) || !Number.isFinite(month)) return monthStart;
  const dt = new Date(Date.UTC(year, month, 1));
  return dt.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function normalizePath(pathStr: string): string {
  if (!pathStr) return "";
  const normalized = pathStr.replace(/\\/g, "/");
  const isAbs = normalized.startsWith("/");
  const parts = normalized.split("/").filter((p) => p && p !== ".");
  const stack: string[] = [];
  for (const part of parts) {
    if (part === "..") {
      if (stack.length && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs) {
        stack.push("..");
      }
    } else {
      stack.push(part);
    }
  }
  const res = stack.join("/");
  return isAbs ? "/" + res : res || ".";
}

function isCloudWorkspace(path?: string | null): boolean {
  return Boolean(path && path.trim().startsWith("cloud://"));
}

const CLOUD_WORKSPACE_ROOT = "/home/user/workspace";

export function toRelativeWorkspacePath(
  filePath: string,
  workspaceRoot?: string | null,
): string {
  const clean = normalizePath(filePath.trim().replace(/^file:\/\//, ""));
  if (!workspaceRoot) return clean;
  const base = isCloudWorkspace(workspaceRoot)
    ? CLOUD_WORKSPACE_ROOT
    : normalizePath(workspaceRoot);
  if (!base) return clean;
  if (clean === base) return "";
  const prefix = base.endsWith("/") ? base : `${base}/`;
  if (clean.startsWith(prefix)) {
    return clean.slice(prefix.length);
  }
  return clean;
}

export function splitPathParts(pathStr: string): string[] {
  if (!pathStr) return [];
  return normalizePath(pathStr).split("/").filter(Boolean);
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

function trimTrailingZero(value: string): string {
  return value.endsWith(".0") ? value.slice(0, -2) : value;
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens < 1_000) return String(Math.round(tokens));
  if (tokens < 1_000_000) {
    const thousands = tokens / 1_000;
    return thousands < 100
      ? `${trimTrailingZero(thousands.toFixed(1))}k`
      : `${Math.round(thousands)}k`;
  }
  return `${trimTrailingZero((tokens / 1_000_000).toFixed(1))}M`;
}

const USD_FORMAT = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function formatUsd(amount: number): string {
  return USD_FORMAT.format(amount);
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

export function formatDurationSeconds(
  ms?: number | null,
  live = false,
): string | null {
  if (ms == null || ms < 0) return null;
  if (ms < 1000) return live ? null : "<1s";
  const totalSec = Math.round(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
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
