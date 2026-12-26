import type { WorkspaceRefDto } from '@orch/api-client';
import { formatRelativeIso } from '@orch/api-client/pure';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import { Boxes, CheckCircle2, ChevronRight, Plus } from 'lucide-react-native';
import React, { useCallback, useMemo, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Button, PressableFeedback } from 'heroui-native';
import { showConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { Icon } from '@/components/Icon';
import { useIntervalTick } from '@/components/StatusIndicators';
import { SwipeToDeleteRow } from '@/components/SwipeToDeleteRow';
import { useSessionStore } from '@/data/sessionStore';
import { GitHubIcon } from '@/icons/BrandSvgs';
import { LAYOUT, useAppTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '@/utils/workspaceDisplay';

export function WorkspacesScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useAppTheme();

  const workspaces = useSessionStore((s) => s.workspaces);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const deletingWorkspaceUri = useSessionStore((s) => s.deletingWorkspaceUri);
  const threads = useSessionStore((s) => s.threads);
  const refreshWorkspaces = useSessionStore((s) => s.refreshWorkspaces);
  const deleteWorkspace = useSessionStore((s) => s.deleteWorkspace);
  const setActiveWorkspaceUri = useSessionStore((s) => s.setActiveWorkspaceUri);

  const [refreshing, setRefreshing] = useState(false);
  const nowMs = useIntervalTick(workspaces.length > 0, 60_000);

  const runCountByWs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of threads) {
      counts.set(t.workspaceUri, (counts.get(t.workspaceUri) ?? 0) + 1);
    }
    return counts;
  }, [threads]);

  const handleRefresh = async () => {
    setRefreshing(true);
    await refreshWorkspaces();
    setRefreshing(false);
  };

  const confirmDelete = useCallback(
    (ws: WorkspaceRefDto) => {
      showConfirmDialog({
        title: 'Delete workspace?',
        description: `Removes "${workspaceDisplayName(ws)}" and all associated runs from your cloud sandbox.`,
        confirmLabel: 'Delete',
        destructive: true,
        onConfirm: () => {
          void deleteWorkspace(ws.workspaceUri).catch(() => {});
        },
      });
    },
    [deleteWorkspace],
  );

  return (
    <View className="bg-background flex-1">
      <FlashList
        data={workspaces}
        keyExtractor={(item) => item.workspaceUri}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColorClassName="text-accent"
            colorsClassName="text-accent"
          />
        }
        renderItem={({ item }) => {
          const selected = item.workspaceUri === activeWorkspaceUri;
          const deleting = deletingWorkspaceUri === item.workspaceUri;
          const runCount = runCountByWs.get(item.workspaceUri) ?? 0;
          const relTime = formatRelativeIso(item.lastUsedAt, nowMs);

          return (
            <View className="mb-2 px-5">
              <SwipeToDeleteRow
                itemKey={item.workspaceUri}
                enabled={!deleting}
                borderRadius={28}
                onDelete={() => confirmDelete(item)}
              >
                <PressableFeedback
                  isDisabled={deleting}
                  onPress={() => {
                    void setActiveWorkspaceUri(item.workspaceUri);
                    navigation.navigate('Workspace', {
                      workspaceUri: item.workspaceUri,
                    });
                  }}
                  className={cn(
                    'overflow-hidden rounded-2xl border px-4 py-3.5',
                    selected
                      ? 'border-accent/40 bg-surface-secondary'
                      : 'bg-surface border-transparent',
                    deleting && 'opacity-50',
                  )}
                >
                  <View className="flex-row items-center gap-3.5">
                    {item.repoUrl ? (
                      <GitHubIcon size={22} color={colors.foreground} />
                    ) : (
                      <Icon as={Boxes} className="text-accent size-5.5" />
                    )}
                    <View className="flex-1 gap-0.5">
                      <Text
                        numberOfLines={1}
                        className="text-foreground text-[15px] font-semibold"
                      >
                        {workspaceDisplayName(item)}
                      </Text>
                      <Text numberOfLines={1} className="text-muted text-xs">
                        {workspaceSecondaryLabel(item)} · {runCount} run
                        {runCount === 1 ? '' : 's'} · {relTime}
                      </Text>
                    </View>
                    {selected ? (
                      <Icon as={CheckCircle2} className="text-accent size-5" />
                    ) : (
                      <Icon as={ChevronRight} className="text-muted size-4.5" />
                    )}
                  </View>
                </PressableFeedback>
              </SwipeToDeleteRow>
            </View>
          );
        }}
        ListEmptyComponent={
          <EmptyState
            icon={Boxes}
            title="No workspaces yet"
            subtitle="Create a cloud sandbox or clone a GitHub repository."
            actionLabel="New workspace"
            onAction={() => navigation.navigate('NewWorkspaceSheet')}
          />
        }
        contentContainerStyle={{
          paddingTop: 6,
          paddingBottom: LAYOUT.LIST_BOTTOM_PAD,
        }}
      />

      <Button
        variant="primary"
        size="lg"
        onPress={() => navigation.navigate('NewWorkspaceSheet')}
        accessibilityLabel="New workspace"
        className="absolute right-5 bottom-4 rounded-2xl shadow-md"
      >
        <Icon as={Plus} className="text-accent-foreground size-5.5" />
        <Button.Label className="font-semibold">New workspace</Button.Label>
      </Button>
    </View>
  );
}
