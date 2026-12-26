import type { ToolIcon, WorkedItemDto, WorkedToolCallItemDto } from '@orch/api-client';
import { FlashList } from '@shopify/flash-list';
import {
  Cpu,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe,
  Lightbulb,
  ListChecks,
  Pencil,
  Search,
  Terminal,
  type LucideIcon,
} from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Accordion, Button, Surface } from 'heroui-native';
import { Icon } from '@/components/Icon';
import { type WorkedBlockDto } from '@/data/chatRows';
import { useChatStore } from '@/data/chatStore';
import { cn } from '@/lib/utils';
import { CopyButton } from '../CopyButton';
import { EmptyState } from '../EmptyState';

function iconForTool(icon: ToolIcon): LucideIcon {
  switch (icon) {
    case 'terminal':
      return Terminal;
    case 'search':
      return Search;
    case 'folder':
      return FolderOpen;
    case 'globe':
      return Globe;
    case 'book':
      return FileText;
    case 'cpu':
      return Cpu;
    case 'tasks':
      return ListChecks;
    case 'file':
    default:
      return Pencil;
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
  const statusColorClass =
    item.status === 'error' || item.status === 'denied'
      ? 'text-danger'
      : item.status === 'waiting_approval'
        ? 'text-warning'
        : item.status === 'completed'
          ? 'text-success'
          : 'text-accent';

  const canOpenFile = Boolean(
    item.display.opensArtifact && item.display.fullPath,
  );
  const hasResult = Boolean(item.result?.trim());

  const headerContent = (
    <View className="flex-1 flex-row items-center gap-2.5">
      <Icon
        as={iconForTool(item.display.icon)}
        className={cn('size-4.5', statusColorClass)}
      />
      <View className="flex-1 gap-0.5">
        <Text numberOfLines={1} className="text-foreground text-[15px] font-semibold">
          {item.display.label}
        </Text>
        {item.display.targetText ? (
          <Text numberOfLines={1} className="text-muted text-xs">
            {item.display.targetText}
            {item.display.lineRange ? ` (${item.display.lineRange})` : ''}
          </Text>
        ) : null}
      </View>

      {canOpenFile ? (
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          accessibilityLabel="Open file"
          onPress={() =>
            onOpenFile(
              item.display.fullPath!,
              item.display.filename || item.display.label,
            )
          }
        >
          <Icon as={ExternalLink} className="text-accent size-4.5" />
        </Button>
      ) : null}
    </View>
  );

  if (!hasResult) {
    return (
      <Surface className="border-border mb-2 rounded-xl border p-3">
        {headerContent}
      </Surface>
    );
  }

  return (
    <Accordion
      variant="surface"
      selectionMode="single"
      hideSeparator
      value={expanded ? item.id : undefined}
      onValueChange={() => onToggleExpand(item.id)}
      className="border-border mb-2 rounded-xl border"
    >
      <Accordion.Item value={item.id}>
        <Accordion.Trigger className="px-3 py-3">
          {headerContent}
          <Accordion.Indicator />
        </Accordion.Trigger>

        <Accordion.Content className="gap-1 px-3 pb-3 pt-0">
          <View className="flex-row items-center justify-between">
            <Text className="text-muted text-xs font-medium">Output</Text>
            <CopyButton text={item.result ?? ''} size={14} />
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Text
              selectable
              className="text-foreground font-mono text-[12.5px] leading-5"
            >
              {item.result}
            </Text>
          </ScrollView>
        </Accordion.Content>
      </Accordion.Item>
    </Accordion>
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
      <EmptyState
        icon={Lightbulb}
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
      contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 24 }}
      renderItem={({ item }) => {
        if (item.type === 'thought') {
          return (
            <View className="bg-surface-secondary mb-2 gap-1.5 rounded-xl p-3">
              <View className="flex-row items-center gap-1.5">
                <Icon as={Lightbulb} className="text-muted size-4" />
                <Text className="text-muted text-xs font-medium">
                  Reasoning
                </Text>
              </View>
              <Text selectable className="text-muted text-xs leading-4.5">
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
