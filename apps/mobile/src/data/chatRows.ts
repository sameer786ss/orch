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

export const USER_MESSAGE_COLLAPSED_LINES = 6;
export const MAX_WORKED_FILE_CHIPS = 3;

export type WorkedBlockDto = Extract<TimelineBlockDto, { kind: 'worked' }>;
export type CompactionBlockDto = Extract<TimelineBlockDto, { kind: 'compaction' }>;
export type UserBlockDto = Extract<TimelineBlockDto, { kind: 'user' }>;
export type ResponseBlockDto = Extract<TimelineBlockDto, { kind: 'response' }>;

export interface UserBubbleAttachment {
  name: string;
  mime: string;
  uri: string;
}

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
      attachments: UserBubbleAttachment[];
    }
  | {
      type: 'optimistic_user';
      key: string;
      text: string;
      attachments: UserBubbleAttachment[];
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
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i]!;
    if (it.type === 'tool_call' && it.status === 'waiting_approval') {
      return 'Waiting for approval';
    }
  }

  if (live) {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const it = items[i]!;
      if (it.type === 'tool_call' && it.status === 'running') {
        const target = it.display.targetText?.trim();
        const base = it.display.activeLabel || it.display.label;
        return target ? `${base} ${target}` : base;
      }
    }
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const it = items[i]!;
      if (it.type === 'thought' && it.finishedAt == null) {
        return 'Thinking';
      }
    }
    return 'Working';
  }

  let toolCount = 0;
  for (const it of items) {
    if (it.type === 'tool_call') toolCount += 1;
  }
  const resolvedDurationMs =
    durationMs ??
    (finishedAt != null ? Math.max(0, finishedAt - startedAt) : 0);
  const formatted = formatDurationSeconds(resolvedDurationMs) ?? '<1s';
  if (toolCount > 0) {
    return `Worked for ${formatted} · ${toolCount} step${toolCount === 1 ? '' : 's'}`;
  }
  return `Thought for ${formatted}`;
}

const changedFilesCache = new WeakMap<WorkedItemDto[], ChangedFileChip[]>();

function extractChangedFiles(items: WorkedItemDto[]): ChangedFileChip[] {
  const cached = changedFilesCache.get(items);
  if (cached) return cached;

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
  changedFilesCache.set(items, chips);
  return chips;
}

const userRowCache = new WeakMap<UserBlockDto, Extract<ChatRow, { type: 'user' }>>();
const compactionRowCache = new WeakMap<CompactionBlockDto, Extract<ChatRow, { type: 'compaction' }>>();
const botRowCache = new WeakMap<ResponseBlockDto, Extract<ChatRow, { type: 'bot' }>>();
const workRowLiveCache = new WeakMap<WorkedBlockDto, Extract<ChatRow, { type: 'work' }>>();
const workRowDoneCache = new WeakMap<WorkedBlockDto, Extract<ChatRow, { type: 'work' }>>();
const optimisticRowCache = new WeakMap<PendingSendMessage, Extract<ChatRow, { type: 'optimistic_user' }>>();
const copyRowCache = new Map<string, Extract<ChatRow, { type: 'copy' }>>();

function getUserRow(block: UserBlockDto): Extract<ChatRow, { type: 'user' }> {
  const cached = userRowCache.get(block);
  if (cached) return cached;
  const attachments: UserBubbleAttachment[] = (block.attachments ?? []).map((a) => ({
    name: a.name,
    mime: a.mime,
    uri: a.dataUrl,
  }));
  const row: Extract<ChatRow, { type: 'user' }> = {
    type: 'user',
    key: `user:${block.id}`,
    block,
    attachments,
  };
  userRowCache.set(block, row);
  return row;
}

function getCompactionRow(block: CompactionBlockDto): Extract<ChatRow, { type: 'compaction' }> {
  const cached = compactionRowCache.get(block);
  if (cached) return cached;
  const row: Extract<ChatRow, { type: 'compaction' }> = {
    type: 'compaction',
    key: `compact:${block.id}`,
    block,
  };
  compactionRowCache.set(block, row);
  return row;
}

function getBotRow(block: ResponseBlockDto): Extract<ChatRow, { type: 'bot' }> {
  const cached = botRowCache.get(block);
  if (cached) return cached;
  const row: Extract<ChatRow, { type: 'bot' }> = {
    type: 'bot',
    key: `bot:${block.id}`,
    blockId: block.id,
    text: block.text,
  };
  botRowCache.set(block, row);
  return row;
}

function getCopyRow(
  key: string,
  turnText: string,
  timestampMs: number,
): Extract<ChatRow, { type: 'copy' }> {
  const cached = copyRowCache.get(key);
  if (cached && cached.turnText === turnText && cached.timestampMs === timestampMs) {
    return cached;
  }
  const row: Extract<ChatRow, { type: 'copy' }> = {
    type: 'copy',
    key,
    turnText,
    timestampMs,
  };
  if (copyRowCache.size > 200) {
    copyRowCache.clear();
  }
  copyRowCache.set(key, row);
  return row;
}

function getOptimisticRow(
  pendingSend: PendingSendMessage,
): Extract<ChatRow, { type: 'optimistic_user' }> {
  const cached = optimisticRowCache.get(pendingSend);
  if (cached) return cached;
  const row: Extract<ChatRow, { type: 'optimistic_user' }> = {
    type: 'optimistic_user',
    key: pendingSend.key,
    text: pendingSend.text,
    attachments: pendingSend.attachments.map((a) => ({
      name: a.name,
      mime: a.mime,
      uri: a.uri,
    })),
  };
  optimisticRowCache.set(pendingSend, row);
  return row;
}

const PENDING_WORKING_ROW: Extract<ChatRow, { type: 'pending' }> = {
  type: 'pending',
  key: 'pending:working',
  label: 'Working',
};

const PENDING_SENDING_ROW: Extract<ChatRow, { type: 'pending' }> = {
  type: 'pending',
  key: 'pending:sending',
  label: 'Sending…',
};

function isSortedBySeq(blocks: TimelineBlockDto[]): boolean {
  for (let i = 1; i < blocks.length; i += 1) {
    if (blocks[i]!.seq < blocks[i - 1]!.seq) return false;
  }
  return true;
}

export function rowsOfTimeline(
  blocks: TimelineBlockDto[],
  activeRunId: string | null,
  running: boolean,
  pendingSend?: PendingSendMessage | null,
): ChatRow[] {
  const sorted = isSortedBySeq(blocks) ? blocks : [...blocks].sort((a, b) => a.seq - b.seq);
  const rows: ChatRow[] = [];

  let i = 0;
  while (i < sorted.length) {
    const first = sorted[i]!;
    if (first.kind === 'user') {
      rows.push(getUserRow(first));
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
        const firstBlock = tb;
        const startedAt = tb.startedAt;
        let finishedAt: number | null = tb.finishedAt ?? null;
        let totalDurationMs: number | null = tb.durationMs ?? null;
        let live =
          tb.finishedAt == null &&
          running &&
          (activeRunId ? runId === activeRunId : isLastTurn);

        let groupEnd = j + 1;
        while (
          groupEnd < turnEnd &&
          sorted[groupEnd]!.kind === 'worked' &&
          sorted[groupEnd]!.runId === runId
        ) {
          groupEnd += 1;
        }
        const singleWorked = groupEnd === j + 1;

        if (singleWorked) {
          j = groupEnd;
          const cache = live ? workRowLiveCache : workRowDoneCache;
          const cached = cache.get(firstBlock);
          if (cached) {
            rows.push(cached);
            continue;
          }
          const items = firstBlock.items;
          const hasFailure = items.some(
            (item) =>
              item.type === 'tool_call' &&
              (item.status === 'error' || item.status === 'denied'),
          );
          if (items.length > 0 || live) {
            const row: Extract<ChatRow, { type: 'work' }> = {
              type: 'work',
              key: `work:${firstBlock.id}`,
              runId,
              blockId: firstBlock.id,
              items,
              startedAt,
              finishedAt,
              durationMs: totalDurationMs,
              live,
              hasFailure,
              statusText: workedStatusText(
                items,
                totalDurationMs,
                startedAt,
                finishedAt,
                live,
              ),
              changedFiles: extractChangedFiles(items),
            };
            cache.set(firstBlock, row);
            rows.push(row);
          }
          continue;
        }

        const combinedItems: WorkedItemDto[] = [];
        while (j < groupEnd) {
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
          } else {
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
            key: `work:${firstBlock.id}`,
            runId,
            blockId: firstBlock.id,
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
        rows.push(getCompactionRow(tb));
      } else if (tb.kind === 'response') {
        if (tb.text.trim()) {
          turnTextParts.push(tb.text);
        }
        rows.push(getBotRow(tb));
      }
      j += 1;
    }

    const turnComplete = !(isLastTurn && running);
    const mergedText = turnTextParts.join('\n\n').trim();
    if (turnComplete && mergedText) {
      const lastBlock = sorted[turnEnd - 1]!;
      rows.push(getCopyRow(`copy:${lastBlock.id}`, mergedText, lastTimestampMs));
    } else if (isLastTurn && running && !hasOpenBlock) {
      rows.push(PENDING_WORKING_ROW);
    }
  }

  if (pendingSend) {
    rows.push(getOptimisticRow(pendingSend));
    rows.push(PENDING_SENDING_ROW);
  }

  return rows;
}
