import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import {
  FolderOpen,
  Layers,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
} from 'lucide-react-native';
import React, { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { RunsList, type RunsListEntry } from '@/components/RunList';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { useSessionStore } from '@/data/sessionStore';
import { GitHubIcon } from '@/icons/BrandSvgs';
import { useAppTheme } from '@/lib/theme';
import type { RootStackParamList } from '@/navigation/types';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '@/utils/workspaceDisplay';

export function WorkspaceScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Workspace'>>();
  const { workspaceUri } = route.params;
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();

  const workspaces = useSessionStore((s) => s.workspaces);
  const threads = useSessionStore((s) => s.threads);
  const warmingWorkspaceUri = useSessionStore((s) => s.warmingWorkspaceUri);
  const deletingWorkspaceUri = useSessionStore((s) => s.deletingWorkspaceUri);
  const warmWorkspace = useSessionStore((s) => s.warmWorkspace);
  const deleteWorkspace = useSessionStore((s) => s.deleteWorkspace);
  const bootstrap = useSessionStore((s) => s.bootstrap);

  const startNewChat = useChatStore((s) => s.startNewChat);

  const [refreshing, setRefreshing] = useState(false);

  const workspace = useMemo(
    () => workspaces.find((w) => w.workspaceUri === workspaceUri) ?? null,
    [workspaces, workspaceUri],
  );

  const wsItems = useMemo<RunsListEntry[]>(
    () =>
      threads
        .filter((t) => t.workspaceUri === workspaceUri)
        .map((thread) => ({ kind: 'row', key: thread.id, thread })),
    [threads, workspaceUri],
  );

  const deleting = workspace
    ? deletingWorkspaceUri === workspace.workspaceUri
    : false;

  const confirmDeleteWorkspace = useCallback(() => {
    if (!workspace) return;
    showConfirmDialog({
      title: 'Delete workspace?',
      description: `Removes "${workspaceDisplayName(workspace)}" and all associated runs from your sandbox.`,
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        void deleteWorkspace(workspace.workspaceUri)
          .then(() => {
            navigation.goBack();
          })
          .catch(() => {});
      },
    });
  }, [deleteWorkspace, navigation, workspace]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: workspace ? workspaceDisplayName(workspace) : 'Workspace',
      headerRight: workspace
        ? () => (
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={deleting}
              accessibilityLabel="Delete workspace"
              onPress={confirmDeleteWorkspace}
            >
              {deleting ? (
                <ActivityIndicator size={18} colorClassName="text-destructive" />
              ) : (
                <Icon as={Trash2} className="text-destructive size-5" />
              )}
            </Button>
          )
        : undefined,
    });
  }, [navigation, workspace, deleting, confirmDeleteWorkspace]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    await bootstrap(true);
    setRefreshing(false);
  }, [bootstrap]);

  const handleNewRun = useCallback(() => {
    startNewChat(workspaceUri);
    navigation.navigate('Chat');
  }, [navigation, startNewChat, workspaceUri]);

  if (!workspace) {
    return (
      <View
        className="bg-background flex-1"
        style={{ paddingBottom: insets.bottom }}
      >
        <EmptyState
          icon={FolderOpen}
          title="Workspace unavailable"
          subtitle="This workspace was deleted or is no longer available."
          actionLabel="Go back"
          onAction={() => navigation.goBack()}
        />
      </View>
    );
  }

  const warming = warmingWorkspaceUri === workspace.workspaceUri;

  return (
    <View
      className="bg-background flex-1"
      style={{ paddingBottom: insets.bottom }}
    >
      <RunsList
        items={wsItems}
        refreshing={refreshing}
        onRefresh={() => void handleRefresh()}
        header={
          <View className="px-5 pt-1.5">
            <Card className="bg-card gap-3.5 rounded-3xl border-0 p-4 shadow-none">
              <View className="flex-row items-center gap-3">
                {workspace.repoUrl ? (
                  <GitHubIcon size={22} color={colors.foreground} />
                ) : null}
                <View className="flex-1 gap-0.5">
                  <Text className="text-foreground text-lg font-semibold">
                    {workspaceDisplayName(workspace)}
                  </Text>
                  <Text numberOfLines={2} className="text-muted-foreground text-xs">
                    {workspaceSecondaryLabel(workspace)}
                  </Text>
                </View>
              </View>

              <View className="flex-row flex-wrap items-center gap-2">
                <Button size="sm" className="rounded-full" onPress={handleNewRun}>
                  <Icon as={Plus} className="text-primary-foreground size-4" />
                  <Text>New run</Text>
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  onPress={() =>
                    navigation.navigate('Inspector', {
                      target: { type: 'files', workspaceUri: workspace.workspaceUri },
                    })
                  }
                >
                  <Icon as={FolderOpen} className="text-muted-foreground size-4" />
                  <Text>Files</Text>
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  onPress={() =>
                    navigation.navigate('Inspector', {
                      target: { type: 'terminal', workspaceUri: workspace.workspaceUri },
                    })
                  }
                >
                  <Icon as={Terminal} className="text-muted-foreground size-4" />
                  <Text>Terminal</Text>
                </Button>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={warming}
                  onPress={() => void warmWorkspace(workspace.workspaceUri)}
                >
                  {warming ? (
                    <ActivityIndicator size={14} colorClassName="text-muted-foreground" />
                  ) : (
                    <Icon as={RefreshCw} className="text-muted-foreground size-4" />
                  )}
                  <Text>{warming ? 'Waking…' : 'Wake'}</Text>
                </Button>
              </View>
            </Card>

            <View className="pt-3 pb-1.5">
              <Text className="text-muted-foreground text-sm font-semibold">
                Runs in this workspace
              </Text>
            </View>
          </View>
        }
        empty={
          <EmptyState
            icon={Layers}
            title="No runs here yet"
            subtitle="Start a run in this workspace to inspect or edit files."
            actionLabel="Start run"
            onAction={handleNewRun}
          />
        }
        contentContainerStyle={{ paddingBottom: 24 }}
      />
    </View>
  );
}
