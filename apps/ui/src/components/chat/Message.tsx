import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { MOTION_FAST, MOTION_SMOOTH } from "../../lib/motion";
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
import { Icon, type IconName } from "../ui/Icon";
import { Orbit, ShimmerText } from "../ui/Shimmer";
import { useShell } from "../shell/shellStore";
import { Markdown, renderTextWithMentions } from "./Markdown";
import { usePinnedScroll } from "./usePinnedScroll";

const TOOL_ICONS: Record<Exclude<ToolIcon, "file" | "folder">, IconName> = {
  terminal: "terminal",
  search: "search",
  globe: "globe",
  book: "book",
  cpu: "cpu",
  zapOff: "bolt",
  tasks: "plan",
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

function useAutoOpen(live: boolean, expanded = false) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live) setToggled(null);
    wasLive.current = live;
  }, [live]);
  return [toggled ?? (live || expanded), setToggled] as const;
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
        <ConnectorIcon id={info.connector} fallback={iconName ? <Icon name={iconName} /> : null} />
      ) : info.icon === "globe" ? (
        <ChromeLogo />
      ) : iconName ? (
        <Icon name={iconName} />
      ) : (
        <FileIcon name={info.targetText ?? ""} folder={info.icon === "folder"} />
      )}
      {info.targetText && <span className="truncate">{info.targetText}</span>}
    </span>
  );
}

const ToolStep = memo(function ToolStep({ item }: { item: WorkedToolCallItemDto }) {
  const verbose = useShell((s) => s.density === "verbose");
  const [toggled, setOpen] = useState<boolean | null>(null);
  const open = toggled ?? verbose;
  const { display, status } = item;
  const live = status === "running" || status === "waiting_approval";
  const output = stringifyToolResult(item.result).trim();
  const hasOutput = Boolean(output);
  const outputScroll = usePinnedScroll<HTMLPreElement>({
    active: live && open && hasOutput,
    observeMutations: true,
  });
  const cssStatus = status === "error" || status === "denied" ? "error" : status === "completed" ? "completed" : "running";

  if (!hasOutput) {
    return (
      <div className="step" data-status={cssStatus}>
        <div className="step-head">
          <span>{live ? display.activeLabel : display.label || item.toolName}</span>
          <ToolTarget toolName={item.toolName} info={display} />
          {cssStatus === "error" && <Icon name="alert" aria-label="Tool call failed" />}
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
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setOpen(!open);
            }
          }}
        >
          <span>{live ? display.activeLabel : display.label || item.toolName}</span>
          <ToolTarget toolName={item.toolName} info={display} />
          {cssStatus === "error" && <Icon name="alert" aria-label="Tool call failed" />}
          <Icon name="chev-r" className="step-chevron chevron" />
        </div>
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div
              className="step-body collapse-body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={MOTION_SMOOTH}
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
  const density = useShell((s) => s.density);
  const [open, setOpen] = useAutoOpen(live, density === "verbose");
  const scroll = usePinnedScroll<HTMLDivElement>({ active: live && open, observeMutations: true });
  const liveMs = useLiveDurationMs(live, ms);
  const dur = formatDurationSeconds(liveMs, live);
  if (density === "summary" && !live) return null;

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
        <Icon name="chev-r" className="chevron" />
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div
              className="collapse-body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={MOTION_SMOOTH}
            >
              <div ref={scroll.ref} onScroll={scroll.onScroll} className="thinking">
                <Markdown streaming={live}>{item.text.trim()}</Markdown>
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
  const expanded = useShell((s) => s.density === "verbose");
  const [autoOpen, setOpen] = useAutoOpen(live, expanded);
  const open = block.items.length > 0 && autoOpen;
  const stepsScroll = usePinnedScroll<HTMLDivElement>({ active: live && open, observeMutations: true });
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
      <div className="work">
        <div className="disclosure" data-live={live || undefined} role="status">
          <span className="disclosure-label truncate">{label}</span>
        </div>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="work">
      <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={live || undefined}>
        {live ? <Orbit /> : <Icon name={stopped ? "stop" : "check-c"} className="disclosure-icon" />}
        <span className="disclosure-label truncate">{label}</span>
        <Icon name="chev-r" className="chevron" />
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div
              className="collapse-body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={MOTION_SMOOTH}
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
        {live ? <ShimmerText>{label}</ShimmerText> : <span>{label}</span>}
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="work">
      <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={live || undefined}>
        <Icon name="plan" />
        <span className="disclosure-label truncate">{label}</span>
        <Icon name="chev-r" className="chevron" />
      </CollapsiblePrimitive.Trigger>
      <AnimatePresence initial={false}>
        {open && (
          <CollapsiblePrimitive.Content forceMount asChild>
            <m.div
              className="collapse-body"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={MOTION_SMOOTH}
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

export function CopyAction({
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
          {copied ? <Icon name="check" /> : <Icon name="copy" />}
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
  const [expanded, setExpanded] = useState(false);
  const [hasOverflow, setHasOverflow] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || expanded) return;
    const measure = () => {
      const next = el.scrollHeight > el.clientHeight + 1;
      setHasOverflow((prev) => (prev === next ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [block.text, expanded]);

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
      {block.text && (
        <div className="msg-bubble">
          <div
            ref={textRef}
            className={expanded ? "msg-bubble-text selectable" : "msg-bubble-text selectable clamped"}
          >
            {renderTextWithMentions(block.text)}
          </div>
          {(hasOverflow || expanded) && (
            <button
              type="button"
              className="msg-bubble-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              <span>{expanded ? "Show less" : "Show more"}</span>
              <Icon name="chev-d" className="chevron" />
            </button>
          )}
        </div>
      )}
      <CopyAction text={block.text || undefined} startedAt={block.startedAt} label="Copy prompt" />
    </m.div>
  );
});

export const ResponseBlockView = memo(function ResponseBlockView({
  block,
}: {
  block: Extract<TimelineBlockDto, { kind: "response" }>;
}) {
  const streaming = block.finishedAt == null;

  return (
    <m.div
      data-streaming={streaming || undefined}
      initial={streaming ? { opacity: 0, y: 4 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={MOTION_FAST}
    >
      <Markdown streaming={streaming}>{block.text}</Markdown>
    </m.div>
  );
});
