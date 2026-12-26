import type {
  TimelineBlockDto,
  WorkedItemDto,
} from '@orch/api-client';
import {
  formatDurationSeconds,
  isWriteToolName,
} from '@orch/api-client/pure';

type WorkedToolCallUnion = Extract<WorkedItemDto, { type: 'tool_call' }>;

export const USER_MESSAGE_COLLAPSED_LINES = 6;
export const MAX_WORKED_FILE_CHIPS = 3;

export type WorkedBlockDto = Extract<TimelineBlockDto, { kind: 'worked' }>;
export type CompactionBlockDto = Extract<TimelineBlockDto, { kind: 'compaction' }>;
export type UserBlockDto = Extract<TimelineBlockDto, { kind: 'user' }>;
export type ResponseBlockDto = Extract<TimelineBlockDto, { kind: 'response' }>;

export interface ChangedFileChip {
  fullPath: string;
  label: string;
}

export type ChatRow =
  | {
      type: 'user';
      key: string;
      block: UserBlockDto;
    }
  | {
      type: 'bot';
      key: string;
      block: ResponseBlockDto;
    }
  | {
      type: 'work';
      key: string;
      block: WorkedBlockDto;
      live: boolean;
      statusText: string;
      elapsedSecs: number;
      changedFiles: ChangedFileChip[];
    }
  | {
      type: 'compaction';
      key: string;
      block: CompactionBlockDto;
    }
  | {
      type: 'pending';
      key: string;
      label: string;
    }
  | {
      type: 'copy';
      key: string;
      turnText: string;
      timestampMs: number;
    };

export function workedStatusText(block: WorkedBlockDto, live: boolean): string {
  const items = block.items ?? [];
  const waiting = [...items].reverse().find(
    (it): it is WorkedToolCallUnion =>
      it.type === 'tool_call' && it.status === 'waiting_approval',
  );
  if (waiting) return 'Waiting for approval';

  if (live) {
    const runningTool = [...items].reverse().find(
      (it): it is WorkedToolCallUnion =>
        it.type === 'tool_call' && it.status === 'running',
    );
    if (runningTool) {
      const target = runningTool.display.targetText?.trim();
      const base = runningTool.display.activeLabel || runningTool.display.label;
      return target ? `${base} ${target}` : base;
    }
    const openThought = [...items].reverse().find(
      (it) => it.type === 'thought' && it.finishedAt == null,
    );
    if (openThought) return 'Thinking';
    return 'Working';
  }

  const toolCount = items.filter((it) => it.type === 'tool_call').length;
  const durMs =
    block.durationMs ??
    (block.finishedAt != null ? Math.max(0, block.finishedAt - block.startedAt) : 0);
  const secs = Math.max(1, Math.round(durMs / 1000));
  if (toolCount > 0) {
    return `Worked for ${formatDurationSeconds(secs)} · ${toolCount} step${toolCount === 1 ? '' : 's'}`;
  }
  return `Thought for ${formatDurationSeconds(secs)}`;
}

export function extractChangedFiles(block: WorkedBlockDto): ChangedFileChip[] {
  const seen = new Set<string>();
  const chips: ChangedFileChip[] = [];
  for (const item of block.items ?? []) {
    if (item.type !== 'tool_call') continue;
    if (!isWriteToolName(item.toolName)) continue;
    const fullPath = item.display.fullPath?.trim();
    if (!fullPath || seen.has(fullPath)) continue;
    seen.add(fullPath);
    const label =
      item.display.filename?.trim() ||
      fullPath.split('/').pop() ||
      fullPath;
    chips.push({ fullPath, label });
  }
  return chips;
}

export function rowsOfTimeline(
  blocks: TimelineBlockDto[],
  running: boolean,
  nowMs: number,
): ChatRow[] {
  const sorted = [...blocks].sort((a, b) => a.seq - b.seq);
  const rows: ChatRow[] = [];

  let i = 0;
  while (i < sorted.length) {
    const block = sorted[i]!;
    if (block.kind === 'user') {
      rows.push({
        type: 'user',
        key: `user:${block.id}`,
        block,
      });
      i += 1;
      continue;
    }

    // Group consecutive non-user blocks into a BotTurn
    const turnBlocks: TimelineBlockDto[] = [];
    while (i < sorted.length && sorted[i]!.kind !== 'user') {
      turnBlocks.push(sorted[i]!);
      i += 1;
    }

    const isLastTurn = i === sorted.length;
    let turnTextParts: string[] = [];
    let lastTimestampMs = 0;
    let hasOpenBlock = false;

    for (const tb of turnBlocks) {
      if (tb.finishedAt == null) {
        hasOpenBlock = true;
      }
      lastTimestampMs = tb.finishedAt ?? tb.startedAt ?? lastTimestampMs;

      if (tb.kind === 'worked') {
        const live = tb.finishedAt == null && running && isLastTurn;
        const elapsedMs = live
          ? Math.max(0, nowMs - tb.startedAt)
          : (tb.durationMs ?? (tb.finishedAt != null ? Math.max(0, tb.finishedAt - tb.startedAt) : 0));
        rows.push({
          type: 'work',
          key: `work:${tb.id}`,
          block: tb,
          live,
          statusText: workedStatusText(tb, live),
          elapsedSecs: Math.max(0, Math.round(elapsedMs / 1000)),
          changedFiles: extractChangedFiles(tb),
        });
      } else if (tb.kind === 'compaction') {
        rows.push({
          type: 'compaction',
          key: `compact:${tb.id}`,
          block: tb,
        });
      } else if (tb.kind === 'response') {
        if (tb.text.trim()) {
          turnTextParts.push(tb.text);
        }
        rows.push({
          type: 'bot',
          key: `bot:${tb.id}`,
          block: tb,
        });
      }
    }

    const turnComplete = !(isLastTurn && running);
    const mergedText = turnTextParts.join('\n\n').trim();
    if (turnComplete && mergedText) {
      rows.push({
        type: 'copy',
        key: `copy:${turnBlocks[turnBlocks.length - 1]!.id}`,
        turnText: mergedText,
        timestampMs: lastTimestampMs || Date.now(),
      });
    } else if (isLastTurn && running && !hasOpenBlock) {
      rows.push({
        type: 'pending',
        key: 'pending:working',
        label: 'Working',
      });
    }
  }

  return rows;
}
