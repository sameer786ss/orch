import {
  formatBudgetResetDate,
  formatTokens,
  formatUsd,
} from '@orch/api-client/pure';
import { Cpu } from 'lucide-react-native';
import React from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { useSessionStore } from '@/data/sessionStore';
import { cn } from '@/lib/utils';
import { EmptyState } from '../EmptyState';
import { SheetHeader } from '../SheetHeader';

export function UsageSheet() {
  const insets = useSafeAreaInsets();
  const budget = useSessionStore((s) => s.budget);
  const timeline = useChatStore((s) => s.timeline);

  const limit = budget?.limitUsd ?? 0;
  const spent = budget?.spentUsd ?? 0;
  const remaining = budget?.remainingUsd ?? 0;
  const budgetPct = limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : 0;

  const ctxPct =
    timeline.contextWindow > 0
      ? Math.min(100, Math.round((timeline.promptTokens / timeline.contextWindow) * 100))
      : 0;

  return (
    <ScrollView
      className="bg-popover flex-1"
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <SheetHeader title="Usage & budget" />
      <View className="gap-3 px-5">
        {!budget && !timeline.threadId ? (
          <EmptyState
            icon={Cpu}
            title="No usage data yet"
            subtitle="Monthly spend and run token statistics will appear once loaded."
          />
        ) : null}

        {budget ? (
          <Card className="bg-surface-high gap-3 rounded-3xl border-0 p-4 shadow-none">
            <View className="flex-row items-center justify-between gap-3">
              <View className="flex-1 gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">
                  Monthly budget
                </Text>
                <Text className="text-foreground text-xl font-semibold">
                  {formatUsd(spent)} of {formatUsd(limit)}
                </Text>
                <Text className="text-muted-foreground text-xs">
                  {formatUsd(remaining)} remaining · resets{' '}
                  {formatBudgetResetDate(budget.monthStart)}
                </Text>
              </View>
              <Text
                className={cn(
                  'text-base font-semibold',
                  budget.exceeded ? 'text-destructive' : 'text-primary'
                )}
              >
                {budgetPct}%
              </Text>
            </View>
            <Progress
              value={budgetPct}
              className="bg-surface-highest h-1.5"
              indicatorClassName={budget.exceeded ? 'bg-destructive' : 'bg-primary'}
            />
          </Card>
        ) : null}

        {timeline.threadId ? (
          <Card className="bg-surface-high gap-3 rounded-3xl border-0 p-4 shadow-none">
            <Text className="text-muted-foreground text-xs font-medium">
              Active run context
            </Text>
            <View className="flex-row items-baseline justify-between">
              <Text className="text-foreground text-lg font-semibold">
                {formatTokens(timeline.promptTokens)}
                {timeline.contextWindow > 0
                  ? ` / ${formatTokens(timeline.contextWindow)}`
                  : ' tokens'}
              </Text>
              {timeline.contextWindow > 0 ? (
                <Text className="text-primary text-sm font-semibold">
                  {ctxPct}%
                </Text>
              ) : null}
            </View>

            <View className="flex-row flex-wrap gap-3">
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">Cached</Text>
                <Text className="text-foreground text-[15px] font-semibold">
                  {formatTokens(timeline.cachedTokens)}
                </Text>
              </View>
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">
                  Total input
                </Text>
                <Text className="text-foreground text-[15px] font-semibold">
                  {formatTokens(timeline.totalInputTokens)}
                </Text>
              </View>
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">Output</Text>
                <Text className="text-foreground text-[15px] font-semibold">
                  {formatTokens(timeline.totalOutputTokens)}
                </Text>
              </View>
              <View className="min-w-[42%] gap-0.5">
                <Text className="text-muted-foreground text-xs font-medium">
                  Reasoning
                </Text>
                <Text className="text-foreground text-[15px] font-semibold">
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
