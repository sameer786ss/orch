import { useState, useCallback, useRef, useEffect } from "react";
import type { AuthUserDto } from "@orch/api-client";
import { runtime } from "./runtime";

export type DocumentArtifactKind = "pdf" | "docx" | "xlsx" | "pptx";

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
  const dt = new Date(`${monthStart}T00:00:00Z`);
  dt.setUTCMonth(dt.getUTCMonth() + 1);
  return dt.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const IS_MAC = runtime.isMac;
export const IS_WIN = runtime.isWin;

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

export function toRelativeWorkspacePath(
  path: string,
  workspaceRoot?: string | null,
  cloudRepoDir?: string | null
): string {
  const clean = normalizePath(path.trim().replace(/^file:\/\//, ""));
  if (!workspaceRoot) return clean;
  if (isCloudWorkspace(workspaceRoot)) {
    const base = cloudRepoDir ? normalizePath(cloudRepoDir) : "";
    if (!base) return clean;
    if (clean === base) return "";
    if (clean.startsWith(base + "/")) return clean.slice(base.length + 1);
    return clean;
  }
  const root = normalizePath(workspaceRoot);
  if (clean === root) return "";
  const prefix = root.endsWith("/") ? root : root + "/";
  if (clean.startsWith(prefix)) {
    return clean.slice(prefix.length);
  }
  return clean;
}

export function splitPathParts(pathStr: string): string[] {
  if (!pathStr) return [];
  return normalizePath(pathStr).split("/").filter(Boolean);
}

export function getBasename(pathStr: string): string {
  if (!pathStr) return "";
  const clean = pathStr.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return idx === -1 ? clean : clean.slice(idx + 1);
}

export function getDirname(pathStr: string): string {
  if (!pathStr) return "";
  const clean = pathStr.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  if (idx === -1) return ".";
  if (idx === 0) return "/";
  return clean.slice(0, idx);
}

export function getExt(pathStr: string): string {
  if (!pathStr) return "";
  const base = getBasename(pathStr);
  const idx = base.lastIndexOf(".");
  if (idx <= 0) return "";
  return base.slice(idx + 1).toLowerCase();
}

export function looksLikePath(value: string): boolean {
  return /[\\/]/.test(value) || /\.[a-zA-Z0-9]+$/.test(value);
}

const MENTION_PATTERN = "@\\[([^\\]]+)\\](#L\\d+(?:-\\d+)?)?|@([^\\s@,;:!?#]+)(#L\\d+(?:-\\d+)?)?";

export function createMentionRegex(): RegExp {
  return new RegExp(MENTION_PATTERN, "g");
}

export const AUTO_COMPACT_RATIO = 0.8;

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

export function formatWindow(tokens: number): string {
  if (tokens >= 100_000) return formatTokens(Math.round(tokens / 10_000) * 10_000);
  return formatTokens(tokens);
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

  const copy = useCallback(() => {
    navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setCopied(false), resetMs);
      },
      () => setCopied(false)
    );
  }, [text, resetMs]);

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

export function useLiveDurationMs(
  active: boolean,
  durationMs?: number | null,
): number | null {
  const [elapsed, setElapsed] = useState<number | null>(durationMs ?? null);
  useEffect(() => {
    if (!active) {
      setElapsed(durationMs ?? null);
      return;
    }
    const base = Math.max(0, durationMs ?? 0);
    const start = Date.now() - base;
    setElapsed(base);
    const id = window.setInterval(() => setElapsed(Date.now() - start), 500);
    return () => window.clearInterval(id);
  }, [active, durationMs]);
  return active ? elapsed : (durationMs ?? null);
}
