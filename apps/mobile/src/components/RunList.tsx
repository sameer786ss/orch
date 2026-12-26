import type { ThreadSummaryDto } from '@orch/api-client';
import { formatRelativeIso } from '@orch/api-client/pure';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import { ChevronRight } from 'lucide-react-native';
import React, { useCallback } from 'react';
import {
  Pressable,
  RefreshControl,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';
import { highlightMatches } from '@/utils/formatting';
import { showConfirmDialog } from './ConfirmDialog';
import { RunStatusIndicator, useIntervalTick } from './StatusIndicators';
import { SwipeToDeleteRow } from './SwipeToDeleteRow';

export function isThreadRunning(thread: ThreadSummaryDto): boolean {
  return (
    thread.activeRunStatus === 'running' ||
    thread.activeRunStatus === 'waiting_interaction'
  );
}

function confirmDeleteThread(
  thread: ThreadSummaryDto,
  onConfirm: (thread: ThreadSummaryDto) => void,
): void {
  showConfirmDialog({
    title: 'Delete run?',
    description: `Permanently remove "${thread.title || 'Untitled run'}" and its conversation history?`,
    confirmLabel: 'Delete',
    destructive: true,
    onConfirm: () => onConfirm(thread),
  });
}

function HighlightedText({
  text,
  query,
  className,
  numberOfLines,
}: {
  text: string;
  query: string;
  className?: string;
  numberOfLines?: number;
}) {
  const ranges = highlightMatches(text, query);
  if (ranges.length === 0) {
    return (
      <Text numberOfLines={numberOfLines} className={className}>
        {text}
      </Text>
    );
  }
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((r, idx) => {
    if (r.start > cursor) {
      parts.push(text.slice(cursor, r.start));
    }
    parts.push(
      <Text
        key={`${idx}:${r.start}`}
        className="bg-primary/20 text-primary font-semibold"
      >
        {text.slice(r.start, r.end)}
      </Text>,
    );
    cursor = r.end;
  });
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return (
    <Text numberOfLines={numberOfLines} className={className}>
      {parts}
    </Text>
  );
}

const RunRowItem = React.memo(function RunRowItem({
  thread,
  nowMs,
  searchQuery = '',
  selected = false,
  onPress,
  onLongPress,
  onRequestDelete,
}: {
  thread: ThreadSummaryDto;
  nowMs: number;
  searchQuery?: string;
  selected?: boolean;
  onPress: () => void;
  onLongPress: (thread: ThreadSummaryDto) => void;
  onRequestDelete: (thread: ThreadSummaryDto) => void;
}) {
  const running = isThreadRunning(thread);
  const waiting = thread.activeRunStatus === 'waiting_interaction';
  const failed = thread.activeRunStatus === 'failed';
  const indicatorColorClass = waiting
    ? 'text-warning'
    : running
      ? 'text-primary'
      : failed
        ? 'text-destructive'
        : 'text-muted-foreground';

  const relTime = formatRelativeIso(thread.updatedAt, nowMs);

  return (
    <SwipeToDeleteRow
      itemKey={thread.id}
      borderRadius={14}
      onDelete={() => onRequestDelete(thread)}
    >
      <Pressable
        onPress={onPress}
        onLongPress={() => onLongPress(thread)}
        className={cn(
          'rounded-md px-5 py-3.5 active:opacity-80',
          selected ? 'bg-surface-high' : 'bg-background'
        )}
      >
        <View className="flex-row items-center gap-3">
          <RunStatusIndicator
            running={running}
            colorClassName={indicatorColorClass}
            size={16}
          />
          <View className="flex-1 gap-0.5">
            <HighlightedText
              text={thread.title || 'Untitled run'}
              query={searchQuery}
              numberOfLines={1}
              className="text-foreground text-[15px] font-semibold"
            />
            <View className="flex-row items-center gap-1.5">
              <Text
                numberOfLines={1}
                className="text-muted-foreground text-xs"
              >
                {thread.workspaceLabel || 'Workspace'} · {relTime}
              </Text>
            </View>
          </View>
          <Icon as={ChevronRight} className="text-muted-foreground size-4.5" />
        </View>
      </Pressable>
    </SwipeToDeleteRow>
  );
});

export type RunsListEntry =
  | { kind: 'header'; key: string; title: string }
  | { kind: 'row'; key: string; thread: ThreadSummaryDto };

export function RunsList({
  items,
  selectedThreadId,
  searchQuery = '',
  refreshing = false,
  onRefresh,
  header,
  empty,
  keyboardShouldPersistTaps,
  keyboardDismissMode,
  contentContainerStyle,
}: {
  items: RunsListEntry[];
  selectedThreadId?: string | null;
  searchQuery?: string;
  refreshing?: boolean;
  onRefresh?: () => void;
  header?: React.ReactElement | null;
  empty?: React.ReactElement | null;
  keyboardShouldPersistTaps?: 'always' | 'never' | 'handled';
  keyboardDismissMode?: 'none' | 'on-drag' | 'interactive';
  contentContainerStyle?: StyleProp<ViewStyle>;
}) {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const deleteThread = useChatStore((s) => s.deleteThread);
  const nowMs = useIntervalTick(items.length > 0, 30_000);

  const handleLongPress = useCallback(
    (thread: ThreadSummaryDto) => {
      navigation.navigate('RenameRunSheet', { thread });
    },
    [navigation],
  );

  const handleRequestDelete = useCallback(
    (thread: ThreadSummaryDto) => {
      confirmDeleteThread(thread, (target) => {
        void deleteThread(target.id);
      });
    },
    [deleteThread],
  );

  const renderItem = useCallback(
    ({ item }: { item: RunsListEntry }) => {
      if (item.kind === 'header') {
        return (
          <View className="px-5 pt-3 pb-1.5">
            <Text className="text-muted-foreground text-sm font-semibold">
              {item.title}
            </Text>
          </View>
        );
      }
      return (
        <RunRowItem
          thread={item.thread}
          nowMs={nowMs}
          searchQuery={searchQuery}
          selected={selectedThreadId != null && item.thread.id === selectedThreadId}
          onPress={() => navigation.navigate('Chat', { threadId: item.thread.id })}
          onLongPress={handleLongPress}
          onRequestDelete={handleRequestDelete}
        />
      );
    },
    [
      nowMs,
      searchQuery,
      selectedThreadId,
      navigation,
      handleLongPress,
      handleRequestDelete,
    ],
  );

  return (
    <FlashList
      data={items}
      keyExtractor={(item) => item.key}
      getItemType={(item) => item.kind}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      keyboardDismissMode={keyboardDismissMode}
      refreshControl={
        onRefresh ? (
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColorClassName="text-primary"
            colorsClassName="text-primary"
          />
        ) : undefined
      }
      ListHeaderComponent={header}
      renderItem={renderItem}
      ListEmptyComponent={empty}
      contentContainerStyle={contentContainerStyle}
    />
  );
}
