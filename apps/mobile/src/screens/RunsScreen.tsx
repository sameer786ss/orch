import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { OrchFilterChip } from '../components/Actions';
import { OrchEmptyState, OrchNotice } from '../components/Feedback';
import { OrchCenteredLoader } from '../components/Progress';
import {
  isThreadRunning,
  RunsList,
  type RunsListEntry,
} from '../components/RunList';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { Symbol, Symbols } from '../icons/Symbols';
import type { RootStackParamList } from '../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

type RunFilter = 'all' | 'active';

export function RunsScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();

  const threads = useSessionStore((s) => s.threads);
  const bootstrapping = useSessionStore((s) => s.bootstrapping);
  const bootstrapped = useSessionStore((s) => s.bootstrapped);
  const bootstrapError = useSessionStore((s) => s.bootstrapError);
  const bootstrap = useSessionStore((s) => s.bootstrap);

  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const startNewChat = useChatStore((s) => s.startNewChat);

  const [filter, setFilter] = useState<RunFilter>('all');
  const [refreshing, setRefreshing] = useState(false);

  const items = useMemo<RunsListEntry[]>(() => {
    const running = threads.filter((t) => isThreadRunning(t));
    const recent = threads.filter((t) => !isThreadRunning(t));
    const list: RunsListEntry[] = [];
    if (running.length > 0) {
      list.push({ kind: 'header', key: 'hdr:active', title: 'Active' });
      for (const thread of running) {
        list.push({ kind: 'row', key: thread.id, thread });
      }
    }
    if (filter === 'all' && recent.length > 0) {
      list.push({ kind: 'header', key: 'hdr:recent', title: 'Recent' });
      for (const thread of recent) {
        list.push({ kind: 'row', key: thread.id, thread });
      }
    }
    return list;
  }, [threads, filter]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await bootstrap(true);
    setRefreshing(false);
  }, [bootstrap]);

  const handleStartNewRun = useCallback(() => {
    startNewChat();
    navigation.navigate('Chat');
  }, [navigation, startNewChat]);

  if (!bootstrapped && bootstrapping) {
    return <OrchCenteredLoader />;
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <RunsList
        items={items}
        selectedThreadId={activeThreadId}
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        header={
          <View>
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
        empty={
          <OrchEmptyState
            glyph={Symbols.Stacks}
            title={filter === 'active' ? 'No active runs' : 'No runs yet'}
            subtitle={
              filter === 'active'
                ? 'Active or pending tasks appear here while running.'
                : 'Start a new run to ask Orch to inspect, edit, or run code.'
            }
            actionLabel="New run"
            onAction={handleStartNewRun}
          />
        }
        contentContainerStyle={styles.listContent}
      />

      <View
        style={[
          styles.fabWrap,
          { backgroundColor: colors.primaryContainer },
        ]}
      >
        <Pressable
          onPress={handleStartNewRun}
          android_ripple={{ color: `${colors.onPrimaryContainer}24`, foreground: true }}
          accessibilityRole="button"
          accessibilityLabel="New run"
          style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
        >
          <Symbol glyph={Symbols.Add} size={22} color={colors.onPrimaryContainer} />
          <Text
            style={[
              OrchTextStyles.labelLarge,
              { color: colors.onPrimaryContainer },
            ]}
          >
            New run
          </Text>
        </Pressable>
      </View>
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
    paddingTop: 4,
    paddingBottom: 8,
  },
  noticePad: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 8,
  },
  listContent: {
    paddingBottom: OrchDimens.ListBottom,
  },
  fabWrap: {
    position: 'absolute',
    right: 20,
    bottom: 16,
    borderRadius: OrchShapes.large,
    elevation: 4,
    overflow: 'hidden',
  },
  fab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 52,
    paddingHorizontal: 18,
  },
  fabPressed: {
    opacity: 0.88,
  },
});
