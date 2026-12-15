import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MastraDBMessage, MastraMessagePart } from "@mastra/client-js";
import {
  extractUserMessageText,
  inferToolDisplay,
  type ToolDisplayInfo,
  type ToolIcon,
} from "@orch/protocol";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { MOTION_EXPAND, MOTION_FAST } from "../../lib/motion";
import { useChatStore } from "../../lib/store";
import { formatDurationSeconds, useCopy, useLiveDurationMs } from "../../lib/utils";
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

type ReasoningPart = Extract<MastraMessagePart, { type: "reasoning" }>;
type ToolPart = Extract<MastraMessagePart, { type: "tool-invocation" }>;
type ErrorPart = Extract<MastraMessagePart, { type: "error" }>;
type StepItem =
  | { kind: "reasoning"; id: string; text: string; active: boolean }
  | { kind: "tool"; id: string; part: ToolPart };

type Segment =
  | { kind: "work"; id: string; active: boolean; stopped: boolean; items: StepItem[] }
  | { kind: "text"; id: string; text: string }
  | { kind: "error"; id: string; message: string };

function toolStatus(inv: ToolPart["toolInvocation"]): "running" | "completed" | "error" {
  if (inv.state === "output-error" || inv.isError) return "error";
  if (inv.state === "result" || inv.state === "output-denied") return "completed";
  return "running";
}

function stringifyToolResult(result: unknown): string {
  if (result == null) return "";
  if (typeof result === "string") return result;
  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

function buildAssistantSegments(
  parts: MastraMessagePart[],
  streaming: boolean,
  stopped: boolean,
): Segment[] {
  const segments: Segment[] = [];
  let workCounter = 0;

  const ensureWork = (): Extract<Segment, { kind: "work" }> => {
    const last = segments[segments.length - 1];
    if (last?.kind === "work") return last;
    const next: Segment = {
      kind: "work",
      id: `work-${workCounter++}`,
      active: streaming,
      stopped,
      items: [],
    };
    segments.push(next);
    return next;
  };

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.type === "reasoning") {
      const rp = part as ReasoningPart;
      const text = rp.reasoning ?? "";
      if (!text.trim() && !streaming) continue;
      const isLast = i === parts.length - 1;
      ensureWork().items.push({
        kind: "reasoning",
        id: `reason-${i}`,
        text,
        active: streaming && isLast,
      });
    } else if (part.type === "tool-invocation") {
      const tp = part as ToolPart;
      ensureWork().items.push({
        kind: "tool",
        id: tp.toolInvocation.toolCallId || `tool-${i}`,
        part: tp,
      });
    } else if (part.type === "text") {
      const prev = segments[segments.length - 1];
      if (prev?.kind === "work") prev.active = false;
      const text = part.text ?? "";
      if (!text.trim()) continue;
      if (prev?.kind === "text") {
        prev.text += prev.text.endsWith("\n") ? text : `\n${text}`;
      } else {
        segments.push({ kind: "text", id: `text-${i}`, text });
      }
    } else if (part.type === "error") {
      const ep = part as ErrorPart;
      segments.push({
        kind: "error",
        id: `err-${i}`,
        message: ep.error.message || "Agent execution failed",
      });
    }
  }

  return segments;
}

function resolveToolDisplay(inv: ToolPart["toolInvocation"]): ToolDisplayInfo {
  const precomputed = (inv as { display?: ToolDisplayInfo }).display;
  if (precomputed) return precomputed;
  return inferToolDisplay(inv.toolName, (inv.args ?? {}) as Record<string, unknown>);
}

function liveStatus(items: StepItem[]): string {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "tool" && toolStatus(item.part.toolInvocation) === "running") {
      const info = resolveToolDisplay(item.part.toolInvocation);
      const target = (info.filename ?? info.targetText ?? "").replace(/\s+/g, " ").trim();
      return target ? `${info.activeLabel} ${target}` : info.activeLabel;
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

function ToolTarget({ toolName, info }: { toolName: string; info: ToolDisplayInfo }) {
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

const ToolStep = memo(function ToolStep({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false);
  const inv = part.toolInvocation;
  const status = toolStatus(inv);
  const display = useMemo(() => resolveToolDisplay(inv), [inv]);
  const liveOutput = useChatStore((s) => s.activeToolOutputs[inv.toolCallId]);
  const rawOutput = liveOutput ?? (inv.errorText || stringifyToolResult(inv.result));
  const output = rawOutput.trim();
  const hasOutput = Boolean(output);
  const outputScroll = useLiveAutoScroll<HTMLPreElement>(status === "running", open && hasOutput);

  if (!hasOutput) {
    return (
      <div className="step" data-status={status}>
        <div className="step-head">
          <span>{display.label || inv.toolName}</span>
          <ToolTarget toolName={inv.toolName} info={display} />
          {status === "error" && <Codicon name="warning" aria-label="Tool call failed" />}
        </div>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="step" data-status={status}>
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
          <span>{display.label || inv.toolName}</span>
          <ToolTarget toolName={inv.toolName} info={display} />
          {status === "error" && <Codicon name="warning" aria-label="Tool call failed" />}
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
  item: Extract<StepItem, { kind: "reasoning" }>;
}) {
  const [open, setOpen] = useAutoOpen(item.active);
  const scroll = useLiveAutoScroll<HTMLDivElement>(item.active, open);
  const liveMs = useLiveDurationMs(item.active, null);
  const dur = formatDurationSeconds(liveMs, item.active);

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

export const WorkRun = memo(function WorkRun({
  active,
  stopped,
  items,
}: {
  active: boolean;
  stopped: boolean;
  items: StepItem[];
}) {
  const [autoOpen, setOpen] = useAutoOpen(active);
  const open = items.length > 0 && autoOpen;
  const stepsScroll = useLiveAutoScroll<HTMLDivElement>(active, open);
  const liveMs = useLiveDurationMs(active, null);
  const dur = formatDurationSeconds(liveMs, active);
  const stepSummary = !active && items.length > 0 ? `${items.length} ${items.length === 1 ? "step" : "steps"}` : null;
  const statusBase = active ? liveStatus(items) : null;
  const baseLabel = active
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

  if (items.length === 0) {
    if (!active && !stopped) return null;
    return (
      <div className="work">
        <div className="disclosure" data-live={active || undefined} role="status">
          <span className="disclosure-label truncate">{label}</span>
        </div>
      </div>
    );
  }

  return (
    <CollapsiblePrimitive.Root open={open} onOpenChange={setOpen} className="work">
      <CollapsiblePrimitive.Trigger type="button" className="disclosure" data-live={active || undefined}>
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
                {items.map((item) =>
                  item.kind === "reasoning" ? (
                    <ThinkingStep key={item.id} item={item} />
                  ) : (
                    <ToolStep key={item.id} part={item.part} />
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

function formatMessageTime(ts?: Date | string | number | null): string | null {
  if (!ts) return null;
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function CopyAction({
  text,
  createdAt,
  label = "Copy response",
}: {
  text?: string;
  createdAt?: Date | string | number | null;
  label?: string;
}) {
  const { copied, copy } = useCopy(text ?? "", 1500);
  const time = formatMessageTime(createdAt);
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

interface RawFilePart {
  type: "file";
  data?: string;
  mediaType?: string;
  mimeType?: string;
  filename?: string;
}

function filePartSrc(part: RawFilePart): string | undefined {
  if (!part.data) return undefined;
  if (part.data.startsWith("data:") || part.data.startsWith("blob:") || part.data.startsWith("http")) {
    return part.data;
  }
  const mime = part.mediaType ?? part.mimeType ?? "application/octet-stream";
  return `data:${mime};base64,${part.data}`;
}

export const UserMessage = memo(function UserMessage({
  message,
  animate,
}: {
  message: MastraDBMessage;
  animate: boolean;
}) {
  const parts = message.content?.parts ?? [];
  const text = extractUserMessageText(message);
  const files = parts.filter((p) => p.type === "file") as unknown as RawFilePart[];

  return (
    <m.div
      className="msg-user"
      initial={animate ? { opacity: 0, y: 5 } : false}
      animate={{ opacity: 1, y: 0 }}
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
                previewUrl={filePartSrc(f)}
              />
            );
          })}
        </div>
      )}
      {text && <div className="msg-bubble selectable">{renderTextWithMentions(text)}</div>}
      <CopyAction text={text || undefined} createdAt={message.createdAt} label="Copy prompt" />
    </m.div>
  );
});

export const AssistantTurn = memo(function AssistantTurn({
  messages,
  streaming = false,
  awaitingNextStep = false,
  stopped = false,
  notice = null,
  turnError = null,
  animate = false,
}: {
  messages: MastraDBMessage[];
  streaming?: boolean;
  awaitingNextStep?: boolean;
  stopped?: boolean;
  notice?: string | null;
  turnError?: string | null;
  animate?: boolean;
}) {
  const combinedParts = useMemo(() => {
    const out: MastraMessagePart[] = [];
    for (const msg of messages) {
      const parts = msg.content?.parts ?? [];
      for (const part of parts) {
        out.push(part);
      }
    }
    return out;
  }, [messages]);

  const segments = useMemo(
    () => buildAssistantSegments(combinedParts, streaming, stopped),
    [combinedParts, streaming, stopped],
  );

  const fullText = useMemo(
    () =>
      segments
        .flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []))
        .join("\n\n"),
    [segments],
  );

  const lastMessage = messages[messages.length - 1];
  const lastSegment = segments[segments.length - 1];
  const runActive = lastSegment?.kind === "work" && lastSegment.active;
  const pending = !notice && streaming && !runActive && (segments.length === 0 || awaitingNextStep);

  return (
    <m.div
      className="msg-bot"
      data-streaming={streaming || undefined}
      initial={animate ? { opacity: 0, y: 5 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={MOTION_FAST}
    >
      {segments.map((segment, segIdx) =>
        segment.kind === "work" ? (
          <WorkRun
            key={segment.id}
            active={segment.active}
            stopped={segment.stopped}
            items={segment.items}
          />
        ) : segment.kind === "error" ? (
          <div key={segment.id} className="alert" role="alert">
            <Codicon name="warning" aria-hidden="true" />
            <span>{segment.message}</span>
          </div>
        ) : (
          <Markdown key={segment.id} streaming={streaming && segIdx === segments.length - 1}>
            {segment.text}
          </Markdown>
        ),
      )}
      {pending && <WorkRun active stopped={false} items={[]} />}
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
      {!streaming && <CopyAction text={fullText || undefined} createdAt={lastMessage?.createdAt} />}
    </m.div>
  );
});

export const Message = memo(function Message({
  message,
  streaming = false,
  stopped = false,
  notice = null,
  turnError = null,
  animate = false,
}: {
  message: MastraDBMessage;
  streaming?: boolean;
  stopped?: boolean;
  notice?: string | null;
  turnError?: string | null;
  animate?: boolean;
}) {
  if (message.role === "user") return <UserMessage message={message} animate={animate} />;
  if (message.role === "assistant") {
    return (
      <AssistantTurn
        messages={[message]}
        streaming={streaming}
        stopped={stopped}
        notice={notice}
        turnError={turnError}
        animate={animate}
      />
    );
  }
  return null;
});
