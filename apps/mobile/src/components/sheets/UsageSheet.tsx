import {
  formatBudgetResetDate,
  formatUsd,
} from '@orch/api-client/pure';
import { Wallet } from 'lucide-react-native';
import React from 'react';
import { Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Card } from 'heroui-native';
import { ProgressBar } from '@/components/ProgressBar';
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
    <View
      className="bg-overlay pt-1.5"
      style={{ paddingBottom: Math.max(20, insets.bottom + 14) }}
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
          <Card className="rounded-2xl p-4">
            <Card.Body className="gap-3 p-0">
              <View className="flex-row items-center justify-between gap-3">
                <View className="flex-1 gap-0.5">
                  <Text className="text-muted text-xs font-medium">
                    Monthly budget
                  </Text>
                  <Text className="text-foreground text-xl font-semibold">
                    {formatUsd(spent)} of {formatUsd(limit)}
                  </Text>
                  <Text className="text-muted text-xs">
                    {formatUsd(remaining)} remaining · resets{' '}
                    {formatBudgetResetDate(budget.monthStart)}
                  </Text>
                </View>
                <Text
                  className={cn(
                    'text-base font-semibold tabular-nums',
                    budget.exceeded ? 'text-danger' : 'text-accent',
                  )}
                >
                  {budgetPct}%
                </Text>
              </View>
              <ProgressBar
                value={budgetPct}
                className="bg-surface-tertiary h-1.5"
                indicatorClassName={budget.exceeded ? 'bg-danger' : 'bg-accent'}
              />
            </Card.Body>
          </Card>
        )}
      </View>
    </View>
  );
}
