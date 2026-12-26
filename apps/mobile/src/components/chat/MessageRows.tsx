import {
  formatDurationSeconds,
  formatTokens,
} from '@orch/api-client/pure';
import { Image } from 'expo-image';
import { ChevronDown, ChevronRight, ChevronUp } from 'lucide-react-native';
import React, { useState } from 'react';
import { Pressable, Text as RNText, View } from 'react-native';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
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
    <Text className="text-muted-foreground text-xs font-medium tabular-nums">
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
      <View className="bg-surface-high max-w-[88%] gap-2 rounded-3xl px-4 py-2.5">
        {attachments.length > 0 ? (
          <View className="flex-row flex-wrap gap-1.5">
            {attachments.map((att, idx) => {
              const isImg = att.mime.startsWith('image/');
              return (
                <Pressable
                  key={`${att.name}:${idx}`}
                  disabled={!onOpenAttachment}
                  onPress={() => onOpenAttachment?.(att)}
                  className="bg-surface-highest max-w-[200px] flex-row items-center gap-1.5 overflow-hidden rounded-lg px-2 py-1 active:opacity-80"
                >
                  {isImg ? (
                    <Image
                      source={{ uri: att.uri }}
                      contentFit="cover"
                      style={{ width: 24, height: 24, borderRadius: 6 }}
                    />
                  ) : (
                    <FileIcon name={att.name} size={18} />
                  )}
                  <Text numberOfLines={1} className="text-foreground text-xs font-medium">
                    {att.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}

        {text.trim() ? (
          <>
            <RNText
              selectable
              numberOfLines={
                needsCollapse && !expanded ? USER_MESSAGE_COLLAPSED_LINES : undefined
              }
              className="text-foreground text-[15.5px] leading-5.5"
            >
              {text}
            </RNText>
            {needsCollapse ? (
              <Pressable onPress={() => setExpanded((e) => !e)} hitSlop={6}>
                <Text className="text-primary text-xs font-semibold">
                  {expanded ? 'Show less' : 'Show more'}
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </View>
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
    ? 'text-primary'
    : hasFailure
      ? 'text-destructive'
      : 'text-muted-foreground';

  return (
    <View className="my-1 gap-1.5 px-5">
      <Pressable
        onPress={() => onOpenWorkPanel(runId, blockId)}
        className="flex-row items-center gap-2 rounded-lg py-1 active:opacity-75"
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
            live ? 'text-foreground' : 'text-muted-foreground'
          )}
        >
          {statusText}
        </Text>
        {live ? <LiveElapsed startedAt={startedAt} /> : null}
        <Icon as={ChevronRight} className="text-muted-foreground size-4" />
      </Pressable>

      {changedFiles.length > 0 ? (
        <View className="flex-row flex-wrap gap-1.5 pl-6.5">
          {visibleFiles.map((f) => (
            <Pressable
              key={f.fullPath}
              onPress={() => onOpenFile(f.fullPath, f.label)}
              className="border-border bg-card max-w-[190px] flex-row items-center gap-1.5 overflow-hidden rounded-lg border px-2 py-1 active:opacity-80"
            >
              <FileIcon name={f.label} size={15} />
              <Text numberOfLines={1} className="text-foreground text-xs font-medium">
                {f.label}
              </Text>
            </Pressable>
          ))}
          {overflowCount > 0 ? (
            <Pressable
              onPress={() => onOpenWorkPanel(runId, blockId)}
              className="border-border bg-card flex-row items-center rounded-lg border px-2 py-1 active:opacity-80"
            >
              <Text className="text-muted-foreground text-xs font-medium">
                +{overflowCount}
              </Text>
            </Pressable>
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

  return (
    <Collapsible
      open={expanded && Boolean(block.summary)}
      onOpenChange={(next) => {
        if (block.summary) setExpanded(next);
      }}
      className="border-border bg-card mx-5 my-1 overflow-hidden rounded-xl border px-3 py-2"
    >
      <CollapsibleTrigger asChild disabled={!block.summary}>
        <Pressable className="flex-row items-center gap-2 active:opacity-80">
          <RunStatusIndicator
            running={running}
            colorClassName={running ? 'text-primary' : 'text-muted-foreground'}
            size={14}
          />
          <Text
            numberOfLines={1}
            className="text-muted-foreground flex-1 text-xs font-medium"
          >
            {running
              ? 'Compacting context…'
              : `Context compacted · ${beforeStr} → ${afterStr}`}
          </Text>
          {block.summary ? (
            <Icon
              as={expanded ? ChevronUp : ChevronDown}
              className="text-muted-foreground size-4.5"
            />
          ) : null}
        </Pressable>
      </CollapsibleTrigger>

      {block.summary ? (
        <CollapsibleContent className="pt-2">
          <ChatMarkdown markdown={block.summary} />
        </CollapsibleContent>
      ) : null}
    </Collapsible>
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
          <RunStatusIndicator running colorClassName="text-primary" size={15} />
          <Text className="text-muted-foreground text-xs font-medium">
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
            <Text className="text-muted-foreground text-xs">{clock}</Text>
          ) : null}
        </View>
      );
    }
  }
});
