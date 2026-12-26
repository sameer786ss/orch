import { formatTokens, getClientConstants } from '@orch/api-client/pure';
import { Gauge } from 'lucide-react-native';
import React from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { useActiveChatModel } from '@/data/selectors';
import { cn } from '@/lib/utils';
import { EmptyState } from '../EmptyState';
import { SheetHeader } from '../SheetHeader';

export function ContextSheet() {
  const insets = useSafeAreaInsets();
  const timeline = useChatStore((s) => s.timeline);
  const { model, modelId } = useActiveChatModel();

  const compactionThresholdPct = getClientConstants().compactionThresholdPct;
  const contextWindow = timeline.contextWindow || model?.contextWindow || 0;
  const promptTokens = timeline.promptTokens;
  const pct =
    contextWindow > 0
      ? Math.min(100, Math.max(0, Math.round((promptTokens / contextWindow) * 100)))
      : 0;
  const cachedPct =
    promptTokens > 0
      ? Math.min(100, Math.max(0, Math.round((timeline.cachedTokens / promptTokens) * 100)))
      : 0;
  const totalCachedPct =
    timeline.totalInputTokens > 0
      ? Math.min(
          100,
          Math.max(0, Math.round((timeline.totalCachedTokens / timeline.totalInputTokens) * 100))
        )
      : 0;
  const compacting = timeline.blocks.some(
    (b) => b.kind === 'compaction' && b.status === 'running'
  );

  const toneText =
    pct >= compactionThresholdPct
      ? 'text-destructive'
      : pct >= 65
        ? 'text-warning'
        : 'text-primary';

  const toneBar =
    pct >= compactionThresholdPct
      ? 'bg-destructive'
      : pct >= 65
        ? 'bg-warning'
        : 'bg-primary';

  const hasConversationTotals =
    Boolean(timeline.threadId) &&
    (timeline.totalInputTokens > 0 ||
      timeline.totalOutputTokens > 0 ||
      timeline.totalReasoningTokens > 0);

  return (
    <ScrollView
      className="bg-popover flex-1"
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <SheetHeader
        title="Context"
        subtitle={model?.name ?? modelId}
      />
      <View className="gap-3 px-5">
        {contextWindow <= 0 && !timeline.threadId ? (
          <EmptyState
            icon={Gauge}
            title="No context data yet"
            subtitle="Send a message to inspect token usage for this chat."
          />
        ) : null}

        {contextWindow > 0 ? (
          <Card className="bg-surface-high gap-3 rounded-3xl border-0 p-4 shadow-none">
            <View className="flex-row items-baseline justify-between gap-3">
              <Text className="text-muted-foreground text-xs font-medium">
                Context window
              </Text>
              <Text className={cn('text-sm font-semibold tabular-nums', toneText)}>
                {formatTokens(promptTokens)} / {formatTokens(contextWindow)} · {pct}%
              </Text>
            </View>
            <Progress
              value={pct}
              className="bg-surface-highest h-1.5"
              indicatorClassName={toneBar}
            />
            <Text className="text-muted-foreground text-xs">
              {compacting
                ? 'Compacting older context…'
                : `${promptTokens > 0 ? `${cachedPct}% cached · ` : ''}Compacts automatically at ${compactionThresholdPct}%.`}
            </Text>
          </Card>
        ) : null}

        {hasConversationTotals ? (
          <Card className="bg-surface-high gap-3 rounded-3xl border-0 p-4 shadow-none">
            <View className="flex-row items-baseline justify-between gap-3">
              <Text className="text-muted-foreground text-xs font-medium">
                This chat
              </Text>
              {timeline.totalInputTokens > 0 ? (
                <Text className="text-muted-foreground text-xs tabular-nums">
                  {totalCachedPct}% cached
                </Text>
              ) : null}
            </View>

            <View className="flex-row flex-wrap gap-3">
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">
                  Input
                </Text>
                <Text className="text-foreground text-[15px] font-semibold tabular-nums">
                  {formatTokens(timeline.totalInputTokens)}
                </Text>
              </View>
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">
                  Output
                </Text>
                <Text className="text-foreground text-[15px] font-semibold tabular-nums">
                  {formatTokens(timeline.totalOutputTokens)}
                </Text>
              </View>
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">
                  Cached
                </Text>
                <Text className="text-foreground text-[15px] font-semibold tabular-nums">
                  {formatTokens(timeline.cachedTokens)}
                </Text>
              </View>
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">
                  Reasoning
                </Text>
                <Text className="text-foreground text-[15px] font-semibold tabular-nums">
                  {formatTokens(timeline.totalReasoningTokens)}
                </Text>
              </View>
            </View>
          </Card>
        ) : null}
      </View>
    </ScrollView>
  );
}
