import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle } from 'react-native';
import { Text, TouchableRipple } from 'react-native-paper';
import type { ThreadSummaryDto } from '@orch/api-client';
import { formatRelativeIso } from '@orch/api-client/pure';
import { OrchField } from './Fields';
import { OrchRunStatusIndicator } from './Progress';
import { OrchSwipeToDelete } from './Rows';
import { OrchConfirmSheet, OrchSheet, OrchSheetHeader } from './SheetLayout';
import { OrchButton } from './Actions';
import { highlightMatches } from '../utils/formatting';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

export function isThreadRunning(thread: ThreadSummaryDto): boolean {
  return (
    thread.activeRunStatus === 'running' ||
    thread.activeRunStatus === 'waiting_interaction'
  );
}

export function HighlightedText({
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

export interface RunActionState {
  thread: ThreadSummaryDto;
  mode: 'actions' | 'rename' | 'delete';
}

export function useRunRowActions() {
  const [actionState, setActionState] = useState<RunActionState | null>(null);

  const openActions = useCallback((thread: ThreadSummaryDto) => {
    setActionState({ thread, mode: 'actions' });
  }, []);

  const requestDelete = useCallback((thread: ThreadSummaryDto) => {
    setActionState({ thread, mode: 'delete' });
  }, []);

  const closeActions = useCallback(() => {
    setActionState(null);
  }, []);

  return {
    actionState,
    setActionState,
    openActions,
    requestDelete,
    closeActions,
  };
}

export function RunActionSheets({
  state,
  onChangeState,
  onRename,
  onDelete,
}: {
  state: RunActionState | null;
  onChangeState: (next: RunActionState | null) => void;
  onRename: (thread: ThreadSummaryDto, nextTitle: string) => void;
  onDelete: (thread: ThreadSummaryDto) => void;
}) {
  const { colors } = useOrchTheme();
  const [draftTitle, setDraftTitle] = useState('');

  useEffect(() => {
    if (state?.mode === 'rename') {
      setDraftTitle(state.thread.title);
    }
  }, [state]);

  const activeThread = state?.thread ?? null;

  return (
    <>
      <OrchSheet
        visible={state?.mode === 'actions'}
        onDismiss={() => onChangeState(null)}
      >
        <OrchSheetHeader
          title={activeThread?.title || 'Run'}
          subtitle={activeThread?.workspaceLabel || 'Workspace'}
        />
        <View style={styles.sheetActions}>
          <Pressable
            onPress={() => {
              if (!activeThread) return;
              onChangeState({ thread: activeThread, mode: 'rename' });
            }}
            style={styles.sheetActionRow}
          >
            <Symbol glyph={Symbols.Edit} size={20} color={colors.onSurface} />
            <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
              Rename run
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              if (!activeThread) return;
              onChangeState({ thread: activeThread, mode: 'delete' });
            }}
            style={styles.sheetActionRow}
          >
            <Symbol glyph={Symbols.Delete} size={20} color={colors.error} />
            <Text style={[OrchTextStyles.bodyLarge, { color: colors.error }]}>
              Delete run
            </Text>
          </Pressable>
        </View>
      </OrchSheet>

      <OrchSheet
        visible={state?.mode === 'rename'}
        onDismiss={() => onChangeState(null)}
      >
        <OrchSheetHeader title="Rename run" />
        <View style={styles.renameBody}>
          <OrchField
            value={draftTitle}
            onChangeText={setDraftTitle}
            placeholder="Run title"
            autoFocus
            autoCapitalize="sentences"
            returnKeyType="done"
            onSubmitEditing={() => {
              const trimmed = draftTitle.trim();
              if (activeThread && trimmed) {
                onRename(activeThread, trimmed);
                onChangeState(null);
              }
            }}
          />
          <View style={styles.renameButtons}>
            <OrchButton
              label="Cancel"
              variant="text"
              onPress={() => onChangeState(null)}
            />
            <OrchButton
              label="Save"
              disabled={!draftTitle.trim()}
              onPress={() => {
                const trimmed = draftTitle.trim();
                if (activeThread && trimmed) {
                  onRename(activeThread, trimmed);
                  onChangeState(null);
                }
              }}
            />
          </View>
        </View>
      </OrchSheet>

      <OrchConfirmSheet
        visible={state?.mode === 'delete'}
        title="Delete run?"
        body="This permanently removes this run and its conversation history."
        confirmLabel="Delete"
        confirmVariant="danger"
        onConfirm={() => {
          if (activeThread) {
            onDelete(activeThread);
          }
          onChangeState(null);
        }}
        onDismiss={() => onChangeState(null)}
      />
    </>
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
    <OrchSwipeToDelete onDelete={() => onRequestDelete(thread)}>
      <TouchableRipple
        onPress={onPress}
        onLongPress={() => onLongPress(thread)}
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
      </TouchableRipple>
    </OrchSwipeToDelete>
  );
});

const styles = StyleSheet.create({
  row: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingVertical: 13,
    borderRadius: OrchShapes.medium,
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
  sheetActions: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 12,
    gap: 4,
  },
  sheetActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 6,
    borderRadius: OrchShapes.small,
  },
  renameBody: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 12,
    paddingBottom: 8,
  },
  renameButtons: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
});
