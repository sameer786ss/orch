import { memo, useEffect, useMemo, useRef, useState } from "react";
import * as m from "motion/react-m";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import type { ChatMessageView, MessageItemView, ToolIcon } from "@orch/api-client";
import { formatDurationSeconds, useLiveDurationMs } from "../../lib/diffs";
import { MOTION_FAST } from "../../lib/motion";
import { useCopy } from "../../lib/utils";
import { Attachment } from "../common/Attachment";
import { ChromeLogo } from "../common/BrandIcons";
import { ConnectorIcon } from "../common/ConnectorIcon";
import { FileChip } from "../common/FileChip";
import { FileIcon } from "../common/FileIcon";
import { IconButton } from "../ui/Button";
import { Codicon, type CodiconName } from "../ui/Codicon";
import { Tooltip } from "../ui/Tooltip";
import { useArtifactsStore } from "../../lib/artifacts";
import { InlineDiffCard } from "./InlineDiffCard";
import { Markdown, renderTextWithMentions } from "./Markdown";

const TOOL_ICONS: Record<Exclude<ToolIcon, "file" | "folder">, CodiconName> = {
  terminal: "terminal",
  search: "search",
  globe: "globe",
  book: "book",
  cpu: "chip",
  zapOff: "flame",
};

type ReasoningItem = Extract<MessageItemView, { type: "reasoning" }>;
type ToolCallItem = Extract<MessageItemView, { type: "toolCall" }>;
type WorkRunItem = Extract<MessageItemView, { type: "work" }>;
type CompactedItem = Extract<MessageItemView, { type: "compacted" }>;
type StepItem = ReasoningItem | ToolCallItem;
type Segment =
  | { kind: "work"; id: string; run: WorkRunItem; items: StepItem[] }
  | { kind: "text"; id: string; text: string }
  | { kind: "compacted"; id: string; item: CompactedItem };

const PENDING_RUN: WorkRunItem = { type: "work", id: "pending", active: true, stopped: false };

function buildSegments(items: MessageItemView[]): Segment[] {
  const segments: Segment[] = [];
  for (const item of items) {
    const last = segments[segments.length - 1];
    if (item.type === "compacted") {
      segments.push({ kind: "compacted", id: item.id, item });
    } else if (item.type === "work") {
      segments.push({ kind: "work", id: item.id, run: item, items: [] });
    } else if (item.type === "text") {
      if (!item.text?.trim()) continue;
      if (last?.kind === "text") last.text += last.text.endsWith("\n") ? item.text : `\n${item.text}`;
      else segments.push({ kind: "text", id: item.id, text: item.text });
    } else if (last?.kind === "work") {
      last.items.push(item);
    }
  }
  return segments;
}

function runningText(tool: ToolCallItem): string {
  const info = tool.display;
  const target = (info.filename ?? info.targetText ?? "").replace(/\s+/g, " ").trim();
  return target ? `${info.activeLabel} ${target}` : info.activeLabel;
}

function liveStatus(items: StepItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.type === "toolCall" && item.status === "running") return runningText(item);
  }
  return "Working";
}

function useAutoOpen(live: boolean) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current && !live) setToggled(null);
    wasLive.current = live;
  }, [live]);
  return [toggled ?? live, setToggled] as const;
}

const Divider = memo(function Divider({ item }: { item: CompactedItem }) {
  const time = new Date(item.ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <Tooltip content={`${item.originalMessageCount} earlier messages were summarised to free up context`}>
      <div className="msg-divider" role="separator">
        Context compacted at {time}
      </div>
    </Tooltip>
  );
});

function ToolTarget({ tool }: { tool: ToolCallItem }) {
  const info = tool.display;
  if (!info.connector && info.filename) {
    return (
      <FileChip
        path={info.fullPath ?? ""}
        name={info.filename}
        lineRange={info.lineRange ?? undefined}
        added={info.addedLines ?? undefined}
        removed={info.removedLines ?? undefined}
        interactive={info.opensArtifact}
      />
    );
  }
  const iconName = info.icon !== "file" && info.icon !== "folder" ? TOOL_ICONS[info.icon] : null;
  if (!info.targetText && !info.connector && !iconName) return null;
  return (
    <span className="step-target">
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

const ToolStep = memo(function ToolStep({ tool }: { tool: ToolCallItem }) {
  const [open, setOpen] = useState(false);
  const output = tool.output?.trim() ?? "";
  const diff = tool.diff ?? null;
  const expandable = Boolean(output) || Boolean(diff);

  if (!expandable) {
    return (
      <div className="step" data-status={tool.status}>
        <div className="step-head">
          <span>{tool.display.label || tool.name}</span>
          <ToolTarget tool={tool} />
          {tool.status === "error" && <Codicon name="warning" aria-label="Tool call failed" />}
        </div>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="step" data-status={tool.status}>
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
          <span>{tool.display.label || tool.name}</span>
          <ToolTarget tool={tool} />
          {tool.status === "error" && <Codicon name="warning" aria-label="Tool call failed" />}
          <Codicon name="chevron-right" className="step-chevron chevron" />
        </div>
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Content className="step-body">
        {open && diff && <InlineDiffCard summary={diff} />}
        {output && (!diff || tool.status === "error") && (
          <pre className="step-output selectable">{output}</pre>
        )}
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  );
});

const ThinkingStep = memo(function ThinkingStep({ item }: { item: ReasoningItem }) {
  const [open, setOpen] = useAutoOpen(item.active);
  const bodyRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const liveMs = useLiveDurationMs(item.active, item.durationMs);
  const dur = formatDurationSeconds(liveMs);

  useEffect(() => {
    const el = bodyRef.current;
    if (item.active && open && el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [item.text, item.active, open]);

  const label = item.active
    ? dur
      ? `Thinking · ${dur}`
      : "Thinking"
    : dur
      ? `Thought for ${dur}`
      : "Thought process";

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="step">
      <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={item.active || undefined}>
        <span className="disclosure-label">{label}</span>
        <Codicon name="chevron-right" className="chevron" />
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Content
        ref={bodyRef}
        className="thinking"
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 36;
        }}
      >
        <Markdown>{item.text.trim()}</Markdown>
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  );
});

const WorkRun = memo(function WorkRun({ run, items }: { run: WorkRunItem; items: StepItem[] }) {
  const live = run.active;
  const [autoOpen, setOpen] = useAutoOpen(live);
  const open = items.length > 0 && autoOpen;
  const liveMs = useLiveDurationMs(live, run.durationMs);
  const dur = formatDurationSeconds(liveMs);
  const stepSummary = !live && items.length > 0 ? `${items.length} ${items.length === 1 ? "step" : "steps"}` : null;
  const baseLabel = live
    ? dur
      ? `${liveStatus(items)} · ${dur}`
      : liveStatus(items)
    : run.stopped
      ? dur
        ? `Stopped · ${dur}`
        : "Stopped"
      : dur
        ? `Worked for ${dur}`
        : "Worked";
  const label = stepSummary ? `${baseLabel} · ${stepSummary}` : baseLabel;

  const statusGlyph = live ? (
    <span className="spinner disclosure-spinner" aria-hidden="true" />
  ) : (
    <Codicon name={run.stopped ? "warning" : "check"} className="disclosure-state" />
  );

  if (items.length === 0) {
    return (
      <div className="work-card" data-live={live || undefined}>
        <div className="disclosure" data-live={live || undefined} role="status">
          {statusGlyph}
          <span className="disclosure-label truncate">{label}</span>
        </div>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="work-card" data-live={live || undefined}>
      <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={live || undefined}>
        {statusGlyph}
        <span className="disclosure-label truncate">{label}</span>
        <Codicon name="chevron-right" className="chevron" />
      </CollapsiblePrimitive.Trigger>
      <CollapsiblePrimitive.Content className="steps">
        {items.map((item) =>
          item.type === "reasoning" ? <ThinkingStep key={item.id} item={item} /> : <ToolStep key={item.id} tool={item} />
        )}
      </CollapsiblePrimitive.Content>
    </CollapsiblePrimitive.Root>
  );
});

function formatMessageTime(ts?: number | null): string | null {
  if (!ts || ts <= 0) return null;
  const ms = ts < 10_000_000_000 ? ts * 1000 : ts;
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function CopyAction({
  text,
  ts,
  label = "Copy response",
}: {
  text?: string;
  ts?: number | null;
  label?: string;
}) {
  const { copied, copy } = useCopy(text ?? "", 1500);
  const time = formatMessageTime(ts);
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

function UserMessage({ message }: { message: ChatMessageView }) {
  const text = message.text?.trim() ?? "";
  return (
    <m.div
      className="msg-user"
      initial={{ opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      transition={MOTION_FAST}
    >
      {message.attachments.length > 0 && (
        <div className="msg-files">
          {message.attachments.map((a, i) => (
            <Attachment
              key={`${a.blobId ?? a.name}-${i}`}
              name={a.name}
              isImage={Boolean(a.isImage)}
              path={a.path ?? undefined}
              blobId={a.blobId ?? undefined}
              onOpen={a.path ? () => useArtifactsStore.getState().openFile(a.path!) : undefined}
            />
          ))}
        </div>
      )}
      {text && <div className="msg-bubble selectable">{renderTextWithMentions(text)}</div>}
      <CopyAction text={text || undefined} ts={message.ts} label="Copy prompt" />
    </m.div>
  );
}

function AssistantMessage({ message }: { message: ChatMessageView }) {
  const segments = useMemo(() => buildSegments(message.items), [message.items]);
  const fullText = useMemo(
    () =>
      segments
        .flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []))
        .join("\n\n"),
    [segments]
  );
  const streaming = Boolean(message.streaming);
  const lastSegment = segments[segments.length - 1];
  const runActive = lastSegment?.kind === "work" && lastSegment.run.active;
  const pending = !message.notice && streaming && !runActive && segments.length === 0;

  return (
    <m.div
      className="msg-bot"
      data-streaming={streaming || undefined}
      initial={{ opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      transition={MOTION_FAST}
    >
      {segments.map((segment) =>
        segment.kind === "work" ? (
          <WorkRun key={`work-${segment.id}`} run={segment.run} items={segment.items} />
        ) : segment.kind === "compacted" ? (
          <Divider key={`cmp-${segment.id}`} item={segment.item} />
        ) : (
          <Markdown key={segment.id} streaming={streaming}>{segment.text}</Markdown>
        )
      )}
      {pending && <WorkRun run={PENDING_RUN} items={[]} />}
      {message.notice && (
        <div className="alert" data-tone="warn" role="status">
          <span>{message.notice}</span>
        </div>
      )}
      {message.error && (
        <div className="alert" role="alert">
          <Codicon name="warning" aria-hidden="true" />
          <span>{message.error}</span>
        </div>
      )}
      {!streaming && <CopyAction text={fullText || undefined} ts={message.ts} />}
    </m.div>
  );
}

export const Message = memo(function Message({ message }: { message: ChatMessageView }) {
  if (message.role === "user") return <UserMessage message={message} />;
  return <AssistantMessage message={message} />;
});
