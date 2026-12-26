import type {
  TimelineBlockDto,
  WorkedItemDto,
} from '@orch/api-client';
import {
  basenameOfPath,
  formatDurationSeconds,
  isWriteToolName,
} from '@orch/api-client/pure';
import type { StagedAttachment } from './attachmentUploader';

type WorkedToolCallUnion = Extract<WorkedItemDto, { type: 'tool_call' }>;

export const USER_MESSAGE_COLLAPSED_LINES = 6;
export const MAX_WORKED_FILE_CHIPS = 3;

export type WorkedBlockDto = Extract<TimelineBlockDto, { kind: 'worked' }>;
export type CompactionBlockDto = Extract<TimelineBlockDto, { kind: 'compaction' }>;
export type UserBlockDto = Extract<TimelineBlockDto, { kind: 'user' }>;

export interface ChangedFileChip {
  fullPath: string;
  label: string;
}

export interface PendingSendMessage {
  key: string;
  text: string;
  attachments: StagedAttachment[];
}

export type ChatRow =
  | {
      type: 'user';
      key: string;
      block: UserBlockDto;
    }
  | {
      type: 'optimistic_user';
      key: string;
      text: string;
      attachments: StagedAttachment[];
    }
  | {
      type: 'bot';
      key: string;
      blockId: string;
      text: string;
    }
  | {
      type: 'work';
      key: string;
      runId: string;
      blockId: string;
      items: WorkedItemDto[];
      startedAt: number;
      finishedAt: number | null;
      durationMs: number | null;
      live: boolean;
      hasFailure: boolean;
      statusText: string;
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

function workedStatusText(
  items: WorkedItemDto[],
  durationMs: number | null,
  startedAt: number,
  finishedAt: number | null,
  live: boolean,
): string {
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
  const resolvedDurationMs =
    durationMs ??
    (finishedAt != null ? Math.max(0, finishedAt - startedAt) : 0);
  const formatted = formatDurationSeconds(resolvedDurationMs) ?? '<1s';
  if (toolCount > 0) {
    return `Worked for ${formatted} · ${toolCount} step${toolCount === 1 ? '' : 's'}`;
  }
  return `Thought for ${formatted}`;
}

function extractChangedFiles(items: WorkedItemDto[]): ChangedFileChip[] {
  const seen = new Set<string>();
  const chips: ChangedFileChip[] = [];
  for (const item of items) {
    if (item.type !== 'tool_call') continue;
    if (item.status !== 'completed') continue;
    if (!isWriteToolName(item.toolName)) continue;
    const fullPath = item.display.fullPath?.trim();
    if (!fullPath || seen.has(fullPath)) continue;
    seen.add(fullPath);
    const label =
      item.display.filename?.trim() ||
      basenameOfPath(fullPath) ||
      fullPath;
    chips.push({ fullPath, label });
  }
  return chips;
}

export function rowsOfTimeline(
  blocks: TimelineBlockDto[],
  activeRunId: string | null,
  running: boolean,
  pendingSend?: PendingSendMessage | null,
): ChatRow[] {
  const sorted = [...blocks].sort((a, b) => a.seq - b.seq);
  const rows: ChatRow[] = [];

  let i = 0;
  while (i < sorted.length) {
    const first = sorted[i]!;
    if (first.kind === 'user') {
      rows.push({
        type: 'user',
        key: `user:${first.id}`,
        block: first,
      });
      i += 1;
      continue;
    }

    const turnStart = i;
    while (i < sorted.length && sorted[i]!.kind !== 'user') {
      i += 1;
    }
    const turnEnd = i;
    const isLastTurn = turnEnd === sorted.length;

    const turnTextParts: string[] = [];
    let lastTimestampMs = 0;
    let hasOpenBlock = false;
    let j = turnStart;

    while (j < turnEnd) {
      const tb = sorted[j]!;
      if (tb.finishedAt == null) {
        hasOpenBlock = true;
      }
      lastTimestampMs = tb.finishedAt ?? tb.startedAt ?? lastTimestampMs;

      if (tb.kind === 'worked') {
        const runId = tb.runId;
        const firstId = tb.id;
        const startedAt = tb.startedAt;
        let finishedAt: number | null = tb.finishedAt ?? null;
        let totalDurationMs: number | null = tb.durationMs ?? null;
        let live =
          tb.finishedAt == null &&
          running &&
          (activeRunId ? runId === activeRunId : isLastTurn);
        const combinedItems: WorkedItemDto[] = [];

        while (j < turnEnd && sorted[j]!.kind === 'worked' && sorted[j]!.runId === runId) {
          const w = sorted[j] as WorkedBlockDto;
          if (w.items?.length) {
            combinedItems.push(...w.items);
          }
          if (w.finishedAt == null) {
            hasOpenBlock = true;
            if (running && (activeRunId ? runId === activeRunId : isLastTurn)) {
              live = true;
            }
          }
          finishedAt = w.finishedAt ?? null;
          lastTimestampMs = w.finishedAt ?? w.startedAt ?? lastTimestampMs;
          if (w.finishedAt != null) {
            totalDurationMs = Math.max(0, w.finishedAt - startedAt);
          } else if (w.finishedAt == null) {
            totalDurationMs = null;
          }
          j += 1;
        }

        const hasFailure = combinedItems.some(
          (item) =>
            item.type === 'tool_call' &&
            (item.status === 'error' || item.status === 'denied'),
        );

        if (combinedItems.length > 0 || live) {
          rows.push({
            type: 'work',
            key: `work:${firstId}`,
            runId,
            blockId: firstId,
            items: combinedItems,
            startedAt,
            finishedAt,
            durationMs: totalDurationMs,
            live,
            hasFailure,
            statusText: workedStatusText(
              combinedItems,
              totalDurationMs,
              startedAt,
              finishedAt,
              live,
            ),
            changedFiles: extractChangedFiles(combinedItems),
          });
        }
        continue;
      }

      if (tb.kind === 'compaction') {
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
          blockId: tb.id,
          text: tb.text,
        });
      }
      j += 1;
    }

    const turnComplete = !(isLastTurn && running);
    const mergedText = turnTextParts.join('\n\n').trim();
    if (turnComplete && mergedText) {
      const lastBlock = sorted[turnEnd - 1]!;
      rows.push({
        type: 'copy',
        key: `copy:${lastBlock.id}`,
        turnText: mergedText,
        timestampMs: lastTimestampMs,
      });
    } else if (isLastTurn && running && !hasOpenBlock) {
      rows.push({
        type: 'pending',
        key: 'pending:working',
        label: 'Working',
      });
    }
  }

  if (pendingSend) {
    rows.push({
      type: 'optimistic_user',
      key: pendingSend.key,
      text: pendingSend.text,
      attachments: pendingSend.attachments,
    });
    rows.push({
      type: 'pending',
      key: 'pending:sending',
      label: 'Sending…',
    });
  }

  return rows;
}
