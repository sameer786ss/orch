import {
  formatBudgetResetDate,
  formatUsd,
} from '@orch/api-client/pure';
import { Wallet } from 'lucide-react-native';
import React from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Card } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Text } from '@/components/ui/text';
import { useSessionStore } from '@/data/sessionStore';
import { cn } from '@/lib/utils';
import { EmptyState } from '../EmptyState';
import { SheetHeader } from '../SheetHeader';

export function UsageSheet() {
  const insets = useSafeAreaInsets();
  const budget = useSessionStore((s) => s.budget);

  const limit = budget?.limitUsd ?? 0;
  const spent = budget?.spentUsd ?? 0;
  const remaining = budget?.remainingUsd ?? 0;
  const budgetPct = limit > 0 ? Math.min(100, Math.round((spent / limit) * 100)) : 0;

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
        {!budget ? (
          <EmptyState
            icon={Wallet}
            title="No budget data yet"
            subtitle="Monthly spend and remaining balance will appear once loaded."
          />
        ) : (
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
                  'text-base font-semibold tabular-nums',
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
        )}
      </View>
    </ScrollView>
  );
}
