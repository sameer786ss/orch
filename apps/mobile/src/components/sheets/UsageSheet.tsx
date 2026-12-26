import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  formatBudgetResetDate,
  formatTokens,
  formatUsd,
} from '@orch/api-client/pure';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchEmptyState } from '../Feedback';
import { OrchProgressBar } from '../Progress';
import { OrchSheetHeader } from '../ScreenLayout';
import { useChatStore } from '../../data/chatStore';
import { useSessionStore } from '../../data/sessionStore';
import { Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function UsageSheet() {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const budget = useSessionStore((s) => s.budget);
  const timeline = useChatStore((s) => s.timeline);

  const limit = budget?.limitUsd ?? 0;
  const spent = budget?.spentUsd ?? 0;
  const remaining = budget?.remainingUsd ?? 0;
  const budgetPct = limit > 0 ? Math.min(1, spent / limit) : 0;

  const ctxPct =
    timeline.contextWindow > 0
      ? Math.min(1, timeline.promptTokens / timeline.contextWindow)
      : 0;

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.surfaceContainerLow }]}
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <OrchSheetHeader title="Usage & budget" />
      <View style={styles.body}>
        {!budget && !timeline.threadId ? (
          <OrchEmptyState
            glyph={Symbols.Memory}
            title="No usage data yet"
            subtitle="Monthly spend and run token statistics will appear once loaded."
          />
        ) : null}

        {budget ? (
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surfaceContainerHigh },
            ]}
          >
            <View style={styles.budgetHeader}>
              <View style={styles.budgetText}>
                <Text
                  style={[
                    OrchTextStyles.labelMedium,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Monthly budget
                </Text>
                <Text
                  style={[OrchTextStyles.headlineSmall, { color: colors.onSurface }]}
                >
                  {formatUsd(spent)} of {formatUsd(limit)}
                </Text>
                <Text
                  style={[
                    OrchTextStyles.bodySmall,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  {formatUsd(remaining)} remaining · resets{' '}
                  {formatBudgetResetDate(budget.monthStart)}
                </Text>
              </View>
              <Text
                style={[
                  OrchTextStyles.titleMedium,
                  { color: budget.exceeded ? colors.error : colors.primary },
                ]}
              >
                {Math.round(budgetPct * 100)}%
              </Text>
            </View>
            <OrchProgressBar
              progress={budgetPct}
              color={budget.exceeded ? colors.error : colors.primary}
            />
          </View>
        ) : null}

        {timeline.threadId ? (
          <View
            style={[
              styles.card,
              { backgroundColor: colors.surfaceContainerHigh },
            ]}
          >
            <Text
              style={[
                OrchTextStyles.labelMedium,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Active run context
            </Text>
            <View style={styles.contextRow}>
              <Text
                style={[OrchTextStyles.titleLarge, { color: colors.onSurface }]}
              >
                {formatTokens(timeline.promptTokens)}
                {timeline.contextWindow > 0
                  ? ` / ${formatTokens(timeline.contextWindow)}`
                  : ' tokens'}
              </Text>
              {timeline.contextWindow > 0 ? (
                <Text
                  style={[
                    OrchTextStyles.labelLarge,
                    { color: colors.primary },
                  ]}
                >
                  {Math.round(ctxPct * 100)}%
                </Text>
              ) : null}
            </View>

            <View style={styles.statsGrid}>
              <View style={styles.statCell}>
                <Text
                  style={[
                    OrchTextStyles.labelSmall,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Cached
                </Text>
                <Text
                  style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                >
                  {formatTokens(timeline.cachedTokens)}
                </Text>
              </View>
              <View style={styles.statCell}>
                <Text
                  style={[
                    OrchTextStyles.labelSmall,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Total input
                </Text>
                <Text
                  style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                >
                  {formatTokens(timeline.totalInputTokens)}
                </Text>
              </View>
              <View style={styles.statCell}>
                <Text
                  style={[
                    OrchTextStyles.labelSmall,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Output
                </Text>
                <Text
                  style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                >
                  {formatTokens(timeline.totalOutputTokens)}
                </Text>
              </View>
              <View style={styles.statCell}>
                <Text
                  style={[
                    OrchTextStyles.labelSmall,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  Reasoning
                </Text>
                <Text
                  style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                >
                  {formatTokens(timeline.totalReasoningTokens)}
                </Text>
              </View>
            </View>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  body: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 12,
  },
  card: {
    borderRadius: OrchShapes.extraLarge,
    padding: 16,
    gap: 12,
  },
  budgetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  budgetText: {
    flex: 1,
    gap: 3,
  },
  contextRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
  },
  statsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  statCell: {
    minWidth: '42%',
    gap: 2,
  },
});
