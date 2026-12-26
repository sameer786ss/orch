import {
  formatDurationSeconds,
  formatTokens,
} from '@orch/api-client/pure';
import { ChevronRight } from 'lucide-react-native';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { Accordion, PressableFeedback, Surface } from 'heroui-native';
import { Icon } from '@/components/Icon';
import { Image } from '@/components/Image';
import {
  MAX_WORKED_FILE_CHIPS,
  USER_MESSAGE_COLLAPSED_LINES,
  type ChangedFileChip,
  type ChatRow,
  type CompactionBlockDto,
  type UserBubbleAttachment,
} from '@/data/chatRows';
import { FileIcon } from '@/icons/FileIcon';
import { cn } from '@/lib/utils';
import { CopyButton } from '../CopyButton';
import { RunStatusIndicator, useIntervalTick } from '../StatusIndicators';
import { ChatMarkdown } from './ChatMarkdown';

function formatMessageClock(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function LiveElapsed({ startedAt }: { startedAt: number }) {
  const nowMs = useIntervalTick(true, 1000);
  const label = formatDurationSeconds(Math.max(0, nowMs - startedAt), true);
  if (!label) return null;
  return (
    <Text className="text-muted text-xs font-medium tabular-nums">
      {label}
    </Text>
  );
}

const UserBubble = React.memo(function UserBubble({
  text,
  attachments,
  pending = false,
  onOpenAttachment,
}: {
  text: string;
  attachments: UserBubbleAttachment[];
  pending?: boolean;
  onOpenAttachment?: (att: UserBubbleAttachment) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const lines = (text || '').split('\n');
  const needsCollapse =
    lines.length > USER_MESSAGE_COLLAPSED_LINES || (text?.length ?? 0) > 420;

  return (
    <View className={cn('my-1.5 items-end px-5', pending && 'opacity-78')}>
      <Surface
        variant="secondary"
        className="max-w-[88%] gap-2 rounded-3xl px-4 py-2.5"
      >
        {attachments.length > 0 ? (
          <View className="flex-row flex-wrap gap-1.5">
            {attachments.map((att, idx) => {
              const isImg = att.mime.startsWith('image/');
              return (
                <PressableFeedback
                  key={`${att.name}:${idx}`}
                  isDisabled={!onOpenAttachment}
                  onPress={() => onOpenAttachment?.(att)}
                  className="bg-surface-tertiary max-w-[200px] flex-row items-center gap-1.5 overflow-hidden rounded-lg px-2 py-1"
                >
                  {isImg ? (
                    <Image
                      source={{ uri: att.uri }}
                      contentFit="cover"
                      className="size-6 rounded-xs"
                    />
                  ) : (
                    <FileIcon name={att.name} size={18} />
                  )}
                  <Text numberOfLines={1} className="text-foreground text-xs font-medium">
                    {att.name}
                  </Text>
                </PressableFeedback>
              );
            })}
          </View>
        ) : null}

        {text.trim() ? (
          <>
            <Text
              selectable
              numberOfLines={
                needsCollapse && !expanded ? USER_MESSAGE_COLLAPSED_LINES : undefined
              }
              className="text-foreground text-[15.5px] leading-5.5"
            >
              {text}
            </Text>
            {needsCollapse ? (
              <Pressable onPress={() => setExpanded((e) => !e)} hitSlop={6}>
                <Text className="text-accent text-xs font-semibold">
                  {expanded ? 'Show less' : 'Show more'}
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </Surface>
    </View>
  );
});

const WorkSummaryRow = React.memo(function WorkSummaryRow({
  runId,
  blockId,
  startedAt,
  live,
  hasFailure,
  statusText,
  changedFiles,
  onOpenWorkPanel,
  onOpenFile,
}: {
  runId: string;
  blockId: string;
  startedAt: number;
  live: boolean;
  hasFailure: boolean;
  statusText: string;
  changedFiles: ChangedFileChip[];
  onOpenWorkPanel: (runId: string, blockId: string) => void;
  onOpenFile: (fullPath: string, label: string) => void;
}) {
  const visibleFiles = changedFiles.slice(0, MAX_WORKED_FILE_CHIPS);
  const overflowCount = Math.max(0, changedFiles.length - MAX_WORKED_FILE_CHIPS);

  const indicatorColorClass = live
    ? 'text-accent'
    : hasFailure
      ? 'text-danger'
      : 'text-muted';

  return (
    <View className="my-1 gap-1.5 px-5">
      <PressableFeedback
        onPress={() => onOpenWorkPanel(runId, blockId)}
        className="flex-row items-center gap-2 rounded-lg py-1"
      >
        <RunStatusIndicator
          running={live}
          colorClassName={indicatorColorClass}
          size={15}
        />
        <Text
          numberOfLines={1}
          className={cn(
            'flex-1 text-xs font-medium',
            live ? 'text-foreground' : 'text-muted',
          )}
        >
          {statusText}
        </Text>
        {live ? <LiveElapsed startedAt={startedAt} /> : null}
        <Icon as={ChevronRight} className="text-muted size-4" />
      </PressableFeedback>

      {changedFiles.length > 0 ? (
        <View className="flex-row flex-wrap gap-1.5 pl-6.5">
          {visibleFiles.map((f) => (
            <PressableFeedback
              key={f.fullPath}
              onPress={() => onOpenFile(f.fullPath, f.label)}
              className="border-border bg-surface max-w-[190px] flex-row items-center gap-1.5 overflow-hidden rounded-lg border px-2 py-1"
            >
              <FileIcon name={f.label} size={15} />
              <Text numberOfLines={1} className="text-foreground text-xs font-medium">
                {f.label}
              </Text>
            </PressableFeedback>
          ))}
          {overflowCount > 0 ? (
            <PressableFeedback
              onPress={() => onOpenWorkPanel(runId, blockId)}
              className="border-border bg-surface flex-row items-center rounded-lg border px-2 py-1"
            >
              <Text className="text-muted text-xs font-medium">
                +{overflowCount}
              </Text>
            </PressableFeedback>
          ) : null}
        </View>
      ) : null}
    </View>
  );
});

const CompactionSummaryRow = React.memo(function CompactionSummaryRow({
  block,
}: {
  block: CompactionBlockDto;
}) {
  const [expanded, setExpanded] = useState(false);
  const running = block.status === 'running';
  const beforeStr = formatTokens(block.tokensBefore);
  const afterStr =
    block.tokensAfter != null ? formatTokens(block.tokensAfter) : '…';

  const headerRow = (
    <View className="flex-1 flex-row items-center gap-2">
      <RunStatusIndicator
        running={running}
        colorClassName={running ? 'text-accent' : 'text-muted'}
        size={14}
      />
      <Text
        numberOfLines={1}
        className="text-muted flex-1 text-xs font-medium"
      >
        {running
          ? 'Compacting context…'
          : `Context compacted · ${beforeStr} → ${afterStr}`}
      </Text>
    </View>
  );

  if (!block.summary) {
    return (
      <Surface className="border-border mx-5 my-1 rounded-xl border px-3 py-2">
        {headerRow}
      </Surface>
    );
  }

  return (
    <Accordion
      variant="surface"
      selectionMode="single"
      hideSeparator
      value={expanded ? block.id : undefined}
      onValueChange={(next: string | undefined) => setExpanded(next === block.id)}
      className="border-border mx-5 my-1 rounded-xl border"
    >
      <Accordion.Item value={block.id}>
        <Accordion.Trigger className="px-3 py-2">
          {headerRow}
          <Accordion.Indicator />
        </Accordion.Trigger>
        <Accordion.Content className="px-3 pb-2.5 pt-1">
          <ChatMarkdown markdown={block.summary} />
        </Accordion.Content>
      </Accordion.Item>
    </Accordion>
  );
});

export const ChatRowRenderer = React.memo(function ChatRowRenderer({
  row,
  workspaceUri,
  onOpenWorkPanel,
  onOpenWorkspaceFile,
  onOpenUserAttachment,
}: {
  row: ChatRow;
  workspaceUri: string | null;
  onOpenWorkPanel: (runId: string, blockId: string) => void;
  onOpenWorkspaceFile: (fullPath: string, title: string) => void;
  onOpenUserAttachment: (att: UserBubbleAttachment) => void;
}) {
  switch (row.type) {
    case 'user':
      return (
        <UserBubble
          text={row.block.text || ''}
          attachments={row.attachments}
          onOpenAttachment={onOpenUserAttachment}
        />
      );
    case 'optimistic_user':
      return (
        <UserBubble
          text={row.text}
          attachments={row.attachments}
          pending
        />
      );
    case 'work':
      return (
        <WorkSummaryRow
          runId={row.runId}
          blockId={row.blockId}
          startedAt={row.startedAt}
          live={row.live}
          hasFailure={row.hasFailure}
          statusText={row.statusText}
          changedFiles={row.changedFiles}
          onOpenWorkPanel={onOpenWorkPanel}
          onOpenFile={onOpenWorkspaceFile}
        />
      );
    case 'compaction':
      return <CompactionSummaryRow block={row.block} />;
    case 'bot':
      return (
        <View className="my-1 px-5">
          <ChatMarkdown
            markdown={row.text}
            workspaceUri={workspaceUri}
            onOpenWorkspaceFile={onOpenWorkspaceFile}
          />
        </View>
      );
    case 'pending':
      return (
        <View className="flex-row items-center gap-2 px-5 py-2">
          <RunStatusIndicator running colorClassName="text-accent" size={15} />
          <Text className="text-muted text-xs font-medium">
            {row.label}
          </Text>
        </View>
      );
    case 'copy': {
      const clock = formatMessageClock(row.timestampMs);
      return (
        <View className="flex-row items-center gap-2 px-4.5 pt-0.5 pb-2.5">
          <CopyButton text={row.turnText} accessibilityLabel="Copy response" />
          {clock ? (
            <Text className="text-muted text-xs">{clock}</Text>
          ) : null}
        </View>
      );
    }
  }
});
