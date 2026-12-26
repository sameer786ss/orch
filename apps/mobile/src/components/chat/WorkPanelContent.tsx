import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import type { ToolIcon, WorkedItemDto, WorkedToolCallItemDto } from '@orch/api-client';
import { type WorkedBlockDto } from '../../data/chatRows';
import { useChatStore } from '../../data/chatStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';
import { OrchCopyButton } from '../CopyButton';
import { OrchEmptyState } from '../Feedback';

function glyphForToolIcon(icon: ToolIcon): string {
  switch (icon) {
    case 'terminal':
      return Symbols.Terminal;
    case 'search':
      return Symbols.Search;
    case 'folder':
      return Symbols.FolderOpen;
    case 'globe':
      return Symbols.Language;
    case 'book':
      return Symbols.Description;
    case 'cpu':
      return Symbols.Memory;
    case 'tasks':
      return Symbols.Checklist;
    case 'file':
    default:
      return Symbols.Edit;
  }
}

const ToolCallRow = React.memo(function ToolCallRow({
  item,
  expanded,
  onToggleExpand,
  onOpenFile,
}: {
  item: WorkedToolCallItemDto;
  expanded: boolean;
  onToggleExpand: (id: string) => void;
  onOpenFile: (path: string, title: string) => void;
}) {
  const { colors, extra } = useOrchTheme();

  const statusColor =
    item.status === 'error' || item.status === 'denied'
      ? colors.error
      : item.status === 'waiting_approval'
        ? colors.secondary
        : item.status === 'completed'
          ? extra.success
          : colors.primary;

  const canOpenFile = Boolean(
    item.display.opensArtifact && item.display.fullPath,
  );
  const hasResult = Boolean(item.result?.trim());

  return (
    <View
      style={[
        styles.itemCard,
        {
          backgroundColor: colors.surfaceContainer,
          borderColor: colors.outlineVariant,
        },
      ]}
    >
      <Pressable
        onPress={() => {
          if (hasResult) onToggleExpand(item.id);
        }}
        android_ripple={
          hasResult ? { color: `${colors.onSurface}18`, foreground: true } : undefined
        }
        style={styles.itemHeader}
      >
        <Symbol
          glyph={glyphForToolIcon(item.display.icon)}
          size={17}
          color={statusColor}
        />
        <View style={styles.itemText}>
          <Text
            numberOfLines={1}
            style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
          >
            {item.display.label}
          </Text>
          {item.display.targetText ? (
            <Text
              numberOfLines={1}
              style={[
                OrchTextStyles.bodySmall,
                { color: colors.onSurfaceVariant },
              ]}
            >
              {item.display.targetText}
              {item.display.lineRange ? ` (${item.display.lineRange})` : ''}
            </Text>
          ) : null}
        </View>

        {canOpenFile ? (
          <Pressable
            onPress={() =>
              onOpenFile(
                item.display.fullPath!,
                item.display.filename || item.display.label,
              )
            }
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Open file"
          >
            <Symbol
              glyph={Symbols.OpenInNew}
              size={17}
              color={colors.primary}
            />
          </Pressable>
        ) : null}

        {hasResult ? (
          <Symbol
            glyph={expanded ? Symbols.ExpandLess : Symbols.ExpandMore}
            size={18}
            color={colors.onSurfaceVariant}
          />
        ) : null}
      </Pressable>

      {expanded && hasResult ? (
        <View style={styles.resultBox}>
          <View style={styles.resultActions}>
            <Text
              style={[
                OrchTextStyles.labelSmall,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Output
            </Text>
            <OrchCopyButton text={item.result ?? ''} size={14} />
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Text selectable style={[CodeTextStyle, { color: colors.onSurface }]}>
              {item.result}
            </Text>
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
});

export function WorkPanelContent({
  runId,
  blockId,
  threadId,
  onOpenFile,
}: {
  runId: string;
  blockId: string;
  threadId?: string | null;
  onOpenFile: (path: string, title: string) => void;
}) {
  const { colors } = useOrchTheme();
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const blocks = useChatStore((s) => s.timeline.blocks);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  const toggleExpanded = React.useCallback((id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const items = useMemo<WorkedItemDto[]>(() => {
    if (threadId && activeThreadId && threadId !== activeThreadId) {
      return [];
    }
    const runWorkBlocks = blocks
      .filter(
        (b): b is WorkedBlockDto =>
          b.kind === 'worked' && (b.runId === runId || b.id === blockId),
      )
      .sort((a, b) => a.seq - b.seq);
    const collected: WorkedItemDto[] = [];
    for (const b of runWorkBlocks) {
      if (b.items?.length) collected.push(...b.items);
    }
    return collected;
  }, [blocks, runId, blockId, threadId, activeThreadId]);

  if (items.length === 0) {
    return (
      <OrchEmptyState
        glyph={Symbols.Lightbulb}
        title="No activity yet"
        subtitle="Steps and tool output appear here as the run executes."
      />
    );
  }

  return (
    <FlashList
      data={items}
      keyExtractor={(item) => item.id}
      getItemType={(item) => item.type}
      contentContainerStyle={styles.scrollContent}
      renderItem={({ item }) => {
        if (item.type === 'thought') {
          return (
            <View
              style={[
                styles.thoughtCard,
                { backgroundColor: colors.surfaceContainerLow },
              ]}
            >
              <View style={styles.thoughtHeader}>
                <Symbol
                  glyph={Symbols.Lightbulb}
                  size={16}
                  color={colors.onSurfaceVariant}
                />
                <Text
                  style={[
                    OrchTextStyles.labelSmall,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Reasoning
                </Text>
              </View>
              <Text
                selectable
                style={[
                  OrchTextStyles.bodySmall,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {item.text}
              </Text>
            </View>
          );
        }
        return (
          <ToolCallRow
            item={item}
            expanded={expandedIds.has(item.id)}
            onToggleExpand={toggleExpanded}
            onOpenFile={onOpenFile}
          />
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 24,
  },
  thoughtCard: {
    borderRadius: OrchShapes.medium,
    padding: 12,
    gap: 6,
    marginBottom: 8,
  },
  thoughtHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  itemCard: {
    borderRadius: OrchShapes.medium,
    borderWidth: 1,
    padding: 12,
    gap: 8,
    marginBottom: 8,
    overflow: 'hidden',
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  itemText: {
    flex: 1,
    gap: 2,
  },
  resultBox: {
    paddingTop: 6,
    gap: 4,
  },
  resultActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
