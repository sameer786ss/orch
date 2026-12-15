import { memo, useCallback, useEffect, useRef, useState } from "react";
import type {
  TimelineBlockDto,
  ToolDisplayDto,
  ToolIcon,
  WorkedItemDto,
  WorkedThoughtItemDto,
  WorkedToolCallItemDto,
} from "@orch/api-client";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { MOTION_EXPAND, MOTION_FAST } from "../../lib/motion";
import {
  formatDurationSeconds,
  formatTokens,
  useCopy,
  useLiveDurationMs,
} from "../../lib/utils";
import { Attachment } from "../common/Attachment";
import { ChromeLogo } from "../common/BrandIcons";
import { ConnectorIcon } from "../common/ConnectorIcon";
import { FileChip } from "../common/FileChip";
import { FileIcon } from "../common/FileIcon";
import { IconButton } from "../ui/Button";
import { Codicon, type CodiconName } from "../ui/Codicon";
import { Markdown, renderTextWithMentions } from "./Markdown";

const TOOL_ICONS: Record<Exclude<ToolIcon, "file" | "folder">, CodiconName> = {
  terminal: "terminal",
  search: "search",
  globe: "globe",
  book: "book",
  cpu: "chip",
  zapOff: "flame",
};

function stringifyToolResult(result: unknown): string {
  if (result == null) return "";
  if (typeof result === "string") return result;
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

function serverElapsed(startedAt: number, finishedAt?: number | null, durationMs?: number | null): {
  live: boolean;
  ms: number | null;
} {
  if (finishedAt != null) {
    return { live: false, ms: durationMs ?? Math.max(0, finishedAt - startedAt) };
  }
  return { live: true, ms: Math.max(0, Date.now() - startedAt) };
}

function liveWorkLabel(items: WorkedItemDto[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (
      item.type === "tool_call" &&
      (item.status === "running" || item.status === "waiting_approval")
    ) {
      const target = (item.display.filename ?? item.display.targetText ?? "")
        .replace(/\s+/g, " ")
        .trim();
      const base =
        item.status === "waiting_approval"
          ? `Waiting approval: ${item.display.label}`
          : item.display.activeLabel;
      return target ? `${base} ${target}` : base;
    }
    if (item.type === "thought" && item.finishedAt == null) {
      return "Thinking";
    }
  }
  return "Working";
}

const AUTO_SCROLL_THRESHOLD_PX = 24;

function useAutoOpen(live: boolean) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live) setToggled(null);
    wasLive.current = live;
  }, [live]);
  return [toggled ?? live, setToggled] as const;
}

function useLiveAutoScroll<T extends HTMLElement>(active: boolean, open: boolean) {
  const ref = useRef<T>(null);
  const pinnedRef = useRef(true);
  const lastScrollTopRef = useRef(0);

  const onScroll = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= AUTO_SCROLL_THRESHOLD_PX;
    if (atBottom) pinnedRef.current = true;
    else if (el.scrollTop < lastScrollTopRef.current - 2) pinnedRef.current = false;
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  useEffect(() => {
    if (!active || !open) return;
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
    const observer = new MutationObserver(sync);
    observer.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [active, open]);

  return { ref, onScroll };
}

function ToolTarget({ toolName, info }: { toolName: string; info: ToolDisplayDto }) {
  if (!info.connector && info.filename) {
    return (
      <FileChip
        path={info.fullPath ?? ""}
        name={info.filename}
        lineRange={info.lineRange ?? undefined}
        interactive={info.opensArtifact}
      />
    );
  }
  const iconName = info.icon !== "file" && info.icon !== "folder" ? TOOL_ICONS[info.icon] : null;
  if (!info.targetText && !info.connector && !iconName) return null;
  return (
    <span className="step-target" title={toolName}>
      {info.connector ? (
        <ConnectorIcon id={info.connector} fallback={iconName ? <Codicon name={iconName} /> : null} />
      ) : info.icon === "globe" ? (
        <ChromeLogo />
      ) : iconName ? (
        <Codicon name={iconName} />
      ) : (
        <FileIcon name={info.targetText ?? ""} folder={info.icon === "folder"} />
      )}
      {info.targetText && <span className="truncate">{info.targetText}</span>}
    </span>
  );
}

const ToolStep = memo(function ToolStep({ item }: { item: WorkedToolCallItemDto }) {
  const [open, setOpen] = useState(false);
  const { display, status } = item;
  const { live, ms } = serverElapsed(item.startedAt, item.finishedAt, item.durationMs);
  const liveMs = useLiveDurationMs(live, ms);
  const dur = formatDurationSeconds(liveMs, live);
  const output = stringifyToolResult(item.result).trim();
  const hasOutput = Boolean(output);
  const outputScroll = useLiveAutoScroll<HTMLPreElement>(live, open && hasOutput);
  const cssStatus = status === "error" || status === "denied" ? "error" : status === "completed" ? "completed" : "running";

  if (!hasOutput) {
    return (
      <div className="step" data-status={cssStatus}>
        <div className="step-head">
          <span>{live ? display.activeLabel : display.label || item.toolName}</span>
          <ToolTarget toolName={item.toolName} info={display} />
          {dur && <span className="step-dur">{dur}</span>}
          {cssStatus === "error" && <Codicon name="warning" aria-label="Tool call failed" />}
        </div>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="step" data-status={cssStatus}>
      <CollapsiblePrimitive.Trigger asChild>
        <div
          className="step-head"
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setOpen((v) => !v);
            }
          }}
        >
          <span>{live ? display.activeLabel : display.label || item.toolName}</span>
          <ToolTarget toolName={item.toolName} info={display} />
          {dur && <span className="step-dur">{dur}</span>}
          {cssStatus === "error" && <Codicon name="warning" aria-label="Tool call failed" />}
          <Codicon name="chevron-right" className="step-chevron chevron" />
        </div>
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div
              className="step-body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={MOTION_EXPAND}
              style={{ overflow: "hidden" }}
            >
              <pre ref={outputScroll.ref} onScroll={outputScroll.onScroll} className="step-output selectable">
                {output}
              </pre>
            </m.div>
          </CollapsiblePrimitive.Content>
        )}
      </AnimatePresence>
    </CollapsiblePrimitive.Root>
  );
});

const ThinkingStep = memo(function ThinkingStep({
  item,
}: {
  item: WorkedThoughtItemDto;
}) {
  const { live, ms } = serverElapsed(item.startedAt, item.finishedAt, item.durationMs);
  const [open, setOpen] = useAutoOpen(live);
  const scroll = useLiveAutoScroll<HTMLDivElement>(live, open);
  const liveMs = useLiveDurationMs(live, ms);
  const dur = formatDurationSeconds(liveMs, live);

  const label = live
    ? dur
      ? `Thinking · ${dur}`
      : "Thinking"
    : dur
      ? `Thought for ${dur}`
      : "Thought process";

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="step">
      <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={live || undefined}>
        <span className="disclosure-label">{label}</span>
        <Codicon name="chevron-right" className="chevron" />
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={MOTION_EXPAND}
              style={{ overflow: "hidden" }}
            >
              <div ref={scroll.ref} onScroll={scroll.onScroll} className="thinking">
                <Markdown>{item.text.trim()}</Markdown>
              </div>
            </m.div>
          </CollapsiblePrimitive.Content>
        )}
      </AnimatePresence>
    </CollapsiblePrimitive.Root>
  );
});

export const WorkedBlockView = memo(function WorkedBlockView({
  block,
  stopped = false,
}: {
  block: Extract<TimelineBlockDto, { kind: "worked" }>;
  stopped?: boolean;
}) {
  const { live, ms } = serverElapsed(block.startedAt, block.finishedAt, block.durationMs);
  const [autoOpen, setOpen] = useAutoOpen(live);
  const open = block.items.length > 0 && autoOpen;
  const stepsScroll = useLiveAutoScroll<HTMLDivElement>(live, open);
  const liveMs = useLiveDurationMs(live, ms);
  const dur = formatDurationSeconds(liveMs, live);
  const stepSummary =
    !live && block.items.length > 0
      ? `${block.items.length} ${block.items.length === 1 ? "step" : "steps"}`
      : null;
  const statusBase = live ? liveWorkLabel(block.items) : null;
  const baseLabel = live
    ? dur
      ? `${statusBase} · ${dur}`
      : statusBase!
    : stopped
      ? dur
        ? `Stopped · ${dur}`
        : "Stopped"
      : dur
        ? `Worked for ${dur}`
        : "Worked";
  const label = stepSummary ? `${baseLabel} · ${stepSummary}` : baseLabel;

  if (block.items.length === 0) {
    if (!live && !stopped) return null;
    return (
      <div className="msg-bot">
        <div className="work">
          <div className="disclosure" data-live={live || undefined} role="status">
            <span className="disclosure-label truncate">{label}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="msg-bot">
      <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="work">
        <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={live || undefined}>
          <span className="disclosure-label truncate">{label}</span>
          <Codicon name="chevron-right" className="chevron" />
        </CollapsiblePrimitive.Trigger>
        <AnimatePresence initial={false}>
          {open && (
            <CollapsiblePrimitive.Content forceMount asChild>
              <m.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={MOTION_EXPAND}
                style={{ overflow: "hidden" }}
              >
                <div ref={stepsScroll.ref} onScroll={stepsScroll.onScroll} className="steps">
                  {block.items.map((item) =>
                    item.type === "thought" ? (
                      <ThinkingStep key={item.id} item={item} />
                    ) : (
                      <ToolStep key={item.id} item={item} />
                    ),
                  )}
                </div>
              </m.div>
            </CollapsiblePrimitive.Content>
          )}
        </AnimatePresence>
      </CollapsiblePrimitive.Root>
    </div>
  );
});

export const CompactionBlockView = memo(function CompactionBlockView({
  block,
}: {
  block: Extract<TimelineBlockDto, { kind: "compaction" }>;
}) {
  const [open, setOpen] = useState(false);
  const { live, ms } = serverElapsed(block.startedAt, block.finishedAt, block.durationMs);
  const liveMs = useLiveDurationMs(live, ms);
  const dur = formatDurationSeconds(liveMs, live);

  const label =
    block.status === "running"
      ? dur
        ? `Compacting context (${block.thresholdPct}%) · ${dur}`
        : `Compacting context (${block.thresholdPct}%)`
      : block.status === "failed"
        ? "Context compaction failed"
        : `Context compacted (${formatTokens(block.tokensBefore)} -> ${formatTokens(block.tokensAfter ?? 0)})${dur ? ` · ${dur}` : ""}`;

  if (!block.summary?.trim()) {
    return (
      <div className="msg-divider compaction-row" data-live={live || undefined} role="status">
        <span className={live ? "shimmer-text" : undefined}>{label}</span>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="work compaction-block">
      <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={live || undefined}>
        <Codicon name="list-tree" />
        <span className="disclosure-label truncate">{label}</span>
        <Codicon name="chevron-right" className="chevron" />
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={MOTION_EXPAND}
              style={{ overflow: "hidden" }}
            >
              <div className="thinking">
                <Markdown>{block.summary.trim()}</Markdown>
              </div>
            </m.div>
          </CollapsiblePrimitive.Content>
        )}
      </AnimatePresence>
    </CollapsiblePrimitive.Root>
  );
});

function formatMessageTime(ts?: number | null): string | null {
  if (!ts) return null;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function CopyAction({
  text,
  startedAt,
  label = "Copy response",
}: {
  text?: string;
  startedAt?: number | null;
  label?: string;
}) {
  const { copied, copy } = useCopy(text ?? "", 1500);
  const time = formatMessageTime(startedAt);
  if (!text && !time) return null;
  return (
    <div className="msg-actions">
      {text && (
        <IconButton label={copied ? "Copied" : label} size="xs" onClick={copy}>
          {copied ? <Codicon name="check" /> : <Codicon name="copy" />}
        </IconButton>
      )}
      {time && <span className="msg-time">{time}</span>}
    </div>
  );
}

export const UserBlockView = memo(function UserBlockView({
  block,
}: {
  block: Extract<TimelineBlockDto, { kind: "user" }>;
}) {
  const files = block.attachments ?? [];

  return (
    <m.div
      className="msg-user"
      initial={{ opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      transition={MOTION_FAST}
    >
      {files.length > 0 && (
        <div className="msg-files">
          {files.map((f, i) => (
            <Attachment
              key={`${f.name}-${i}`}
              name={f.name}
              isImage={f.mime.startsWith("image/")}
              previewUrl={f.dataUrl}
            />
          ))}
        </div>
      )}
      {block.text && <div className="msg-bubble selectable">{renderTextWithMentions(block.text)}</div>}
      <CopyAction text={block.text || undefined} startedAt={block.startedAt} label="Copy prompt" />
    </m.div>
  );
});

export const ResponseBlockView = memo(function ResponseBlockView({
  block,
}: {
  block: Extract<TimelineBlockDto, { kind: "response" }>;
}) {
  if (!block.text.trim()) return null;
  const streaming = block.finishedAt == null;

  return (
    <m.div
      className="msg-bot"
      data-streaming={streaming || undefined}
      initial={streaming ? { opacity: 0, y: 4 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={MOTION_FAST}
    >
      <Markdown streaming={streaming}>{block.text}</Markdown>
      {!streaming && (
        <CopyAction text={block.text.trim() || undefined} startedAt={block.finishedAt ?? block.startedAt} />
      )}
    </m.div>
  );
});
