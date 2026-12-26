import React, { useCallback } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import type { ThreadSummaryDto } from '@orch/api-client';
import { formatRelativeIso } from '@orch/api-client/pure';
import { useChatStore } from '../data/chatStore';
import { highlightMatches } from '../utils/formatting';
import { Symbol, Symbols } from '../icons/Symbols';
import type { RootStackParamList } from '../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { OrchRunStatusIndicator, useIntervalTick } from './Progress';
import { OrchSectionLabel, OrchSwipeToDelete } from './Rows';

export function isThreadRunning(thread: ThreadSummaryDto): boolean {
  return (
    thread.activeRunStatus === 'running' ||
    thread.activeRunStatus === 'waiting_interaction'
  );
}

export function confirmDeleteThread(
  thread: ThreadSummaryDto,
  onConfirm: (thread: ThreadSummaryDto) => void,
): void {
  Alert.alert(
    'Delete run?',
    `Permanently remove "${thread.title || 'Untitled run'}" and its conversation history?`,
    [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => onConfirm(thread),
      },
    ],
  );
}

function HighlightedText({
  text,
  query,
  style,
  highlightColor,
  numberOfLines,
}: {
  text: string;
  query: string;
  style?: StyleProp<TextStyle>;
  highlightColor: string;
  numberOfLines?: number;
}) {
  const ranges = highlightMatches(text, query);
  if (ranges.length === 0) {
    return (
      <Text numberOfLines={numberOfLines} style={style}>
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
        style={{ backgroundColor: `${highlightColor}33`, color: highlightColor }}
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
    <Text numberOfLines={numberOfLines} style={style}>
      {parts}
    </Text>
  );
}

export const RunRowItem = React.memo(function RunRowItem({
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
  const { colors } = useOrchTheme();

  const running = isThreadRunning(thread);
  const waiting = thread.activeRunStatus === 'waiting_interaction';
  const failed = thread.activeRunStatus === 'failed';
  const indicatorColor = waiting
    ? colors.secondary
    : running
      ? colors.primary
      : failed
        ? colors.error
        : colors.onSurfaceVariant;

  const relTime = formatRelativeIso(thread.updatedAt, nowMs);

  return (
    <OrchSwipeToDelete
      borderRadius={OrchShapes.medium}
      onDelete={() => onRequestDelete(thread)}
    >
      <Pressable
        onPress={onPress}
        onLongPress={() => onLongPress(thread)}
        android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
        style={[
          styles.row,
          selected && { backgroundColor: colors.surfaceContainerHigh },
        ]}
      >
        <View style={styles.rowInner}>
          <OrchRunStatusIndicator
            running={running}
            color={indicatorColor}
            halo={running}
            size={16}
          />
          <View style={styles.rowText}>
            <HighlightedText
              text={thread.title || 'Untitled run'}
              query={searchQuery}
              numberOfLines={1}
              style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
              highlightColor={colors.primary}
            />
            <View style={styles.metaRow}>
              <Text
                numberOfLines={1}
                style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}
              >
                {thread.workspaceLabel || 'Workspace'} · {relTime}
              </Text>
            </View>
          </View>
          <Symbol
            glyph={Symbols.ChevronRight}
            size={18}
            color={colors.onSurfaceVariant}
          />
        </View>
      </Pressable>
    </OrchSwipeToDelete>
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
  const { colors } = useOrchTheme();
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
          <OrchSectionLabel
            text={item.title}
            style={styles.sectionHeader}
          />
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
            tintColor={colors.primary}
            colors={[colors.primary]}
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

const styles = StyleSheet.create({
  row: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingVertical: 13,
    borderRadius: OrchShapes.medium,
    overflow: 'hidden',
  },
  rowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionHeader: {
    paddingHorizontal: OrchDimens.PageGutter,
  },
});
