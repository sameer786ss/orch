import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Layers, Plus } from 'lucide-react-native';
import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { EmptyState } from '@/components/EmptyState';
import { NoticeBanner } from '@/components/NoticeBanner';
import { RunsList, isThreadRunning, type RunsListEntry } from '@/components/RunList';
import { CenteredLoader } from '@/components/StatusIndicators';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { useSessionStore } from '@/data/sessionStore';
import { LAYOUT } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';

type RunFilter = 'all' | 'active';

export function RunsScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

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
    return <CenteredLoader />;
  }

  return (
    <View className="bg-background flex-1">
      <RunsList
        items={items}
        selectedThreadId={activeThreadId}
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        header={
          <View>
            <View className="flex-row gap-2 px-5 pt-1 pb-2">
              {(
                [
                  { value: 'all', label: 'All' },
                  { value: 'active', label: 'Running' },
                ] as const
              ).map((opt) => {
                const selected = filter === opt.value;
                return (
                  <Pressable
                    key={opt.value}
                    onPress={() => setFilter(opt.value)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    className={cn(
                      'min-h-9 items-center justify-center rounded-full border px-3.5 py-1.5 active:opacity-80',
                      selected
                        ? 'bg-surface-highest border-transparent'
                        : 'border-input bg-transparent'
                    )}
                  >
                    <Text
                      className={cn(
                        'text-xs font-medium',
                        selected ? 'text-foreground' : 'text-muted-foreground'
                      )}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {bootstrapError ? (
              <View className="px-5 pb-2">
                <NoticeBanner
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
          <EmptyState
            icon={Layers}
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
        contentContainerStyle={{ paddingBottom: LAYOUT.LIST_BOTTOM_PAD }}
      />

      <Button
        variant="tonal"
        onPress={handleStartNewRun}
        accessibilityLabel="New run"
        className="absolute right-5 bottom-4 h-13 rounded-2xl px-4.5 shadow-lg"
      >
        <Icon as={Plus} className="text-primary-container-foreground size-5.5" />
        <Text className="text-primary-container-foreground text-sm font-semibold">
          New run
        </Text>
      </Button>
    </View>
  );
}
