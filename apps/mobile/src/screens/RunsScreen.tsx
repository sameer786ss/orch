import React, { useMemo, useState } from 'react';
import { RefreshControl, SectionList, StyleSheet, View } from 'react-native';
import type { ThreadSummaryDto } from '@orch/api-client';
import { LargeTitle, LauncherPill, useNowMillis } from '../components/HomeChrome';
import { OrchFilterChip } from '../components/Actions';
import { OrchEmptyState, OrchNotice } from '../components/Feedback';
import { OrchCenteredLoader } from '../components/Progress';
import { OrchSectionLabel } from '../components/Rows';
import {
  RunActionSheets,
  RunRowItem,
  isThreadRunning,
  useRunRowActions,
} from '../components/RunList';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { Symbols } from '../icons/Symbols';
import { OrchDimens, useOrchTheme } from '../theme/theme';

type RunFilter = 'all' | 'active';

export function RunsScreen({
  onOpenThread,
  onStartNewRun,
}: {
  onOpenThread: (threadId: string) => void;
  onStartNewRun: () => void;
}) {
  const { colors } = useOrchTheme();
  const threads = useSessionStore((s) => s.threads);
  const bootstrapping = useSessionStore((s) => s.bootstrapping);
  const bootstrapped = useSessionStore((s) => s.bootstrapped);
  const bootstrapError = useSessionStore((s) => s.bootstrapError);
  const bootstrap = useSessionStore((s) => s.bootstrap);

  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const deleteThread = useChatStore((s) => s.deleteThread);
  const renameThread = useChatStore((s) => s.renameThread);

  const [filter, setFilter] = useState<RunFilter>('all');
  const [refreshing, setRefreshing] = useState(false);
  const { actionState, setActionState, openActions, requestDelete } =
    useRunRowActions();

  const hasLiveRuns = useMemo(
    () => threads.some((t) => isThreadRunning(t)),
    [threads],
  );
  const nowMs = useNowMillis(threads.length > 0, hasLiveRuns ? 1000 : 30_000);

  const sections = useMemo(() => {
    const running = threads.filter((t) => isThreadRunning(t));
    const recent = threads.filter((t) => !isThreadRunning(t));
    const list: Array<{ title: string; data: ThreadSummaryDto[] }> = [];
    if (running.length > 0) {
      list.push({ title: 'Active', data: running });
    }
    if (filter === 'all' && recent.length > 0) {
      list.push({ title: 'Recent', data: recent });
    }
    return list;
  }, [threads, filter]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await bootstrap(true);
    setRefreshing(false);
  };

  if (!bootstrapped && bootstrapping) {
    return <OrchCenteredLoader />;
  }

  return (
    <View style={styles.root}>
      <SectionList
        sections={sections}
        keyExtractor={(item) => item.id}
        stickySectionHeadersEnabled={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        ListHeaderComponent={
          <View>
            <LargeTitle title="Runs" />
            <View style={styles.filtersRow}>
              <OrchFilterChip
                label="All"
                selected={filter === 'all'}
                onPress={() => setFilter('all')}
              />
              <OrchFilterChip
                label="Running"
                selected={filter === 'active'}
                onPress={() => setFilter('active')}
              />
            </View>
            {bootstrapError ? (
              <View style={styles.noticePad}>
                <OrchNotice
                  message={bootstrapError}
                  tone="error"
                  actionLabel="Retry"
                  onAction={() => void bootstrap(true)}
                />
              </View>
            ) : null}
          </View>
        }
        renderSectionHeader={({ section }) => (
          <OrchSectionLabel
            text={section.title}
            style={styles.sectionHeader}
          />
        )}
        renderItem={({ item }) => (
          <RunRowItem
            thread={item}
            nowMs={nowMs}
            selected={item.id === activeThreadId}
            onPress={() => onOpenThread(item.id)}
            onLongPress={openActions}
            onRequestDelete={requestDelete}
          />
        )}
        ListEmptyComponent={
          <OrchEmptyState
            glyph={Symbols.Stacks}
            title={filter === 'active' ? 'No active runs' : 'No runs yet'}
            subtitle={
              filter === 'active'
                ? 'Active or pending tasks appear here while running.'
                : 'Start a new run to ask Orch to inspect, edit, or run code.'
            }
            actionLabel="New run"
            onAction={onStartNewRun}
          />
        }
        contentContainerStyle={
          sections.length === 0 ? styles.emptyContainer : styles.listContent
        }
      />

      <LauncherPill
        placeholder="Ask Orch anything…"
        onPress={onStartNewRun}
        onAttachPress={onStartNewRun}
      />

      <RunActionSheets
        state={actionState}
        onChangeState={setActionState}
        onRename={(thread, title) => void renameThread(thread.id, title)}
        onDelete={(thread) => void deleteThread(thread.id)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  filtersRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 8,
  },
  noticePad: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 8,
  },
  sectionHeader: {
    paddingHorizontal: OrchDimens.PageGutter,
  },
  listContent: {
    paddingBottom: OrchDimens.ListBottom,
  },
  emptyContainer: {
    flexGrow: 1,
  },
});
