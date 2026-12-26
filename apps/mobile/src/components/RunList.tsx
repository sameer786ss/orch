import React from 'react';
import {
  Alert,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import type { ThreadSummaryDto } from '@orch/api-client';
import { formatRelativeIso } from '@orch/api-client/pure';
import { highlightMatches } from '../utils/formatting';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { OrchRunStatusIndicator } from './Progress';
import { OrchSwipeToDelete } from './Rows';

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
});
