import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import type { ToolIcon, WorkedItemDto, WorkedToolCallItemDto } from '@orch/api-client';
import { type WorkedBlockDto } from '../../data/chatRows';
import { useChatStore } from '../../data/chatStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';
import { OrchCopyButton } from '../CopyButton';
import { OrchEmptyState } from '../Feedback';
import { OrchExpandable } from '../ScreenLayout';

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
  onOpenFile,
}: {
  item: WorkedToolCallItemDto;
  onOpenFile: (path: string, title: string) => void;
}) {
  const { colors, extra } = useOrchTheme();
  const [expanded, setExpanded] = useState(false);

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

  return (
    <Surface
      elevation={0}
      backgroundColor={colors.surfaceContainer}
      borderRadius={OrchShapes.medium}
      style={[styles.itemCard, { borderColor: colors.outlineVariant }]}
    >
      <Pressable
        onPress={() => {
          if (item.result?.trim()) setExpanded((e) => !e);
        }}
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
            accessibilityLabel="Open file"
          >
            <Symbol
              glyph={Symbols.OpenInNew}
              size={17}
              color={colors.primary}
            />
          </Pressable>
        ) : null}

        {item.result?.trim() ? (
          <Symbol
            glyph={expanded ? Symbols.ExpandLess : Symbols.ExpandMore}
            size={18}
            color={colors.onSurfaceVariant}
          />
        ) : null}
      </Pressable>

      <OrchExpandable expanded={expanded && Boolean(item.result?.trim())}>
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
      </OrchExpandable>
    </Surface>
  );
});

export function WorkPanelContent({
  runId,
  blockId,
  onOpenFile,
}: {
  runId: string;
  blockId: string;
  onOpenFile: (path: string, title: string) => void;
}) {
  const { colors } = useOrchTheme();
  const blocks = useChatStore((s) => s.timeline.blocks);

  const items = useMemo<WorkedItemDto[]>(() => {
    const sorted = [...blocks].sort((a, b) => a.seq - b.seq);
    const runWorkBlocks = sorted.filter(
      (b): b is WorkedBlockDto =>
        b.kind === 'worked' && (b.runId === runId || b.id === blockId),
    );
    const collected: WorkedItemDto[] = [];
    for (const b of runWorkBlocks) {
      if (b.items?.length) collected.push(...b.items);
    }
    return collected;
  }, [blocks, runId, blockId]);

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
    <ScrollView contentContainerStyle={styles.scrollContent}>
      {items.map((item) => {
        if (item.type === 'thought') {
          return (
            <Surface
              key={item.id}
              elevation={0}
              backgroundColor={colors.surfaceContainerLow}
              borderRadius={OrchShapes.medium}
              style={styles.thoughtCard}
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
            </Surface>
          );
        }
        return (
          <ToolCallRow
            key={item.id}
            item={item}
            onOpenFile={onOpenFile}
          />
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 24,
    gap: 8,
  },
  thoughtCard: {
    borderRadius: OrchShapes.medium,
    padding: 12,
    gap: 6,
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
