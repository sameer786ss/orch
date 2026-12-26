import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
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
  style: any;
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

export function RunRowItem({
  thread,
  nowMs,
  searchQuery = '',
  selected = false,
  onPress,
  onRename,
  onDelete,
}: {
  thread: ThreadSummaryDto;
  nowMs: number;
  searchQuery?: string;
  selected?: boolean;
  onPress: () => void;
  onRename: (nextTitle: string) => void;
  onDelete: () => void;
}) {
  const { colors } = useOrchTheme();
  const [actionsOpen, setActionsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [draftTitle, setDraftTitle] = useState(thread.title);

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
    <>
      <OrchSwipeToDelete onDelete={() => setConfirmDelete(true)}>
        <TouchableRipple
          onPress={onPress}
          onLongPress={() => {
            setDraftTitle(thread.title);
            setActionsOpen(true);
          }}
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

      <OrchSheet visible={actionsOpen} onDismiss={() => setActionsOpen(false)}>
        <OrchSheetHeader
          title={thread.title || 'Run'}
          subtitle={thread.workspaceLabel || 'Workspace'}
        />
        <View style={styles.sheetActions}>
          <Pressable
            onPress={() => {
              setActionsOpen(false);
              setDraftTitle(thread.title);
              setRenaming(true);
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
              setActionsOpen(false);
              setConfirmDelete(true);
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

      <OrchSheet visible={renaming} onDismiss={() => setRenaming(false)}>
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
              if (draftTitle.trim()) {
                onRename(draftTitle.trim());
                setRenaming(false);
              }
            }}
          />
          <View style={styles.renameButtons}>
            <OrchButton
              label="Cancel"
              variant="text"
              onPress={() => setRenaming(false)}
            />
            <OrchButton
              label="Save"
              disabled={!draftTitle.trim()}
              onPress={() => {
                onRename(draftTitle.trim());
                setRenaming(false);
              }}
            />
          </View>
        </View>
      </OrchSheet>

      <OrchConfirmSheet
        visible={confirmDelete}
        title="Delete run?"
        body="This permanently removes this run and its conversation history."
        confirmLabel="Delete"
        confirmVariant="danger"
        onConfirm={() => {
          setConfirmDelete(false);
          onDelete();
        }}
        onDismiss={() => setConfirmDelete(false)}
      />
    </>
  );
}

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
