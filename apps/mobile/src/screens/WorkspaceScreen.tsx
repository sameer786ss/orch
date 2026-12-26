import React, { useCallback, useMemo, useState } from 'react';
import { Alert, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import type { ThreadSummaryDto } from '@orch/api-client';
import {
  OrchActionChip,
  OrchButton,
  OrchIconButton,
} from '../components/Actions';
import { OrchEmptyState } from '../components/Feedback';
import { useNowMillis } from '../components/HomeChrome';
import { confirmDeleteThread, RunRowItem } from '../components/RunList';
import { OrchSectionLabel } from '../components/Rows';
import { OrchScaffold, OrchTopBar } from '../components/ScreenLayout';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { GitHubIcon } from '../icons/BrandSvgs';
import { Symbols } from '../icons/Symbols';
import type { RootStackParamList } from '../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '../utils/workspaceDisplay';

export function WorkspaceScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Workspace'>>();
  const { workspaceUri } = route.params;
  const { colors } = useOrchTheme();

  const workspaces = useSessionStore((s) => s.workspaces);
  const threads = useSessionStore((s) => s.threads);
  const warmingWorkspaceUri = useSessionStore((s) => s.warmingWorkspaceUri);
  const deletingWorkspaceUri = useSessionStore((s) => s.deletingWorkspaceUri);
  const warmWorkspace = useSessionStore((s) => s.warmWorkspace);
  const deleteWorkspace = useSessionStore((s) => s.deleteWorkspace);
  const refreshWorkspaces = useSessionStore((s) => s.refreshWorkspaces);
  const bootstrap = useSessionStore((s) => s.bootstrap);

  const startNewChat = useChatStore((s) => s.startNewChat);
  const deleteThread = useChatStore((s) => s.deleteThread);

  const [refreshing, setRefreshing] = useState(false);
  const nowMs = useNowMillis(true, 30_000);

  const workspace = useMemo(
    () => workspaces.find((w) => w.workspaceUri === workspaceUri) ?? null,
    [workspaces, workspaceUri],
  );

  const wsThreads = useMemo(
    () => threads.filter((t) => t.workspaceUri === workspaceUri),
    [threads, workspaceUri],
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refreshWorkspaces(), bootstrap(true)]);
    setRefreshing(false);
  };

  const handleNewRun = useCallback(() => {
    startNewChat(workspaceUri);
    navigation.navigate('Chat', { workspaceUri });
  }, [navigation, startNewChat, workspaceUri]);

  const handleLongPress = useCallback(
    (thread: ThreadSummaryDto) => {
      navigation.navigate('RunActionsSheet', { thread });
    },
    [navigation],
  );

  const handleRequestDeleteThread = useCallback(
    (thread: ThreadSummaryDto) => {
      confirmDeleteThread(thread, (target) => {
        void deleteThread(target.id);
      });
    },
    [deleteThread],
  );

  if (!workspace) {
    return (
      <OrchScaffold
        applyBottomInset
        topBar={
          <OrchTopBar title="Workspace" onBack={() => navigation.goBack()} />
        }
      >
        <OrchEmptyState
          glyph={Symbols.FolderOpen}
          title="Workspace unavailable"
          subtitle="This workspace was deleted or is no longer available."
          actionLabel="Go back"
          onAction={() => navigation.goBack()}
        />
      </OrchScaffold>
    );
  }

  const warming = warmingWorkspaceUri === workspace.workspaceUri;
  const deleting = deletingWorkspaceUri === workspace.workspaceUri;

  const confirmDeleteWorkspace = () => {
    Alert.alert(
      'Delete workspace?',
      `Removes "${workspaceDisplayName(workspace)}" and all associated runs from your sandbox.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void deleteWorkspace(workspace.workspaceUri)
              .then(() => {
                navigation.goBack();
              })
              .catch(() => {});
          },
        },
      ],
    );
  };

  return (
    <OrchScaffold
      applyBottomInset
      topBar={
        <OrchTopBar
          title={workspaceDisplayName(workspace)}
          onBack={() => navigation.goBack()}
          actions={
            <OrchIconButton
              glyph={Symbols.Delete}
              color={colors.error}
              loading={deleting}
              disabled={deleting}
              accessibilityLabel="Delete workspace"
              onPress={confirmDeleteWorkspace}
            />
          }
        />
      }
    >
      <FlashList
        data={wsThreads}
        keyExtractor={(item) => item.id}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        ListHeaderComponent={
          <View style={styles.headerBlock}>
            <View
              style={[
                styles.heroCard,
                { backgroundColor: colors.surfaceContainer },
              ]}
            >
              <View style={styles.heroTop}>
                {workspace.repoUrl ? (
                  <GitHubIcon size={22} color={colors.onSurface} />
                ) : null}
                <View style={styles.heroText}>
                  <Text style={[OrchTextStyles.titleLarge, { color: colors.onSurface }]}>
                    {workspaceDisplayName(workspace)}
                  </Text>
                  <Text
                    numberOfLines={2}
                    style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}
                  >
                    {workspaceSecondaryLabel(workspace)}
                  </Text>
                </View>
              </View>

              <View style={styles.actionsRow}>
                <OrchButton
                  label="New run"
                  glyph={Symbols.Add}
                  size="small"
                  onPress={handleNewRun}
                />
                <OrchActionChip
                  label="Files"
                  glyph={Symbols.FolderOpen}
                  onPress={() =>
                    navigation.navigate('Inspector', {
                      target: { type: 'files', workspaceUri: workspace.workspaceUri },
                    })
                  }
                />
                <OrchActionChip
                  label="Terminal"
                  glyph={Symbols.Terminal}
                  onPress={() =>
                    navigation.navigate('Inspector', {
                      target: { type: 'terminal', workspaceUri: workspace.workspaceUri },
                    })
                  }
                />
                <OrchActionChip
                  label={warming ? 'Waking…' : 'Wake'}
                  glyph={Symbols.Refresh}
                  loading={warming}
                  disabled={warming}
                  onPress={() => void warmWorkspace(workspace.workspaceUri)}
                />
              </View>
            </View>

            <OrchSectionLabel text="Runs in this workspace" />
          </View>
        }
        renderItem={({ item }) => (
          <RunRowItem
            thread={item}
            nowMs={nowMs}
            onPress={() => navigation.navigate('Chat', { threadId: item.id })}
            onLongPress={handleLongPress}
            onRequestDelete={handleRequestDeleteThread}
          />
        )}
        ListEmptyComponent={
          <OrchEmptyState
            glyph={Symbols.Stacks}
            title="No runs here yet"
            subtitle="Start a run in this workspace to inspect or edit files."
            actionLabel="Start run"
            onAction={handleNewRun}
          />
        }
        contentContainerStyle={styles.listContent}
      />
    </OrchScaffold>
  );
}

const styles = StyleSheet.create({
  headerBlock: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 6,
  },
  heroCard: {
    borderRadius: OrchShapes.extraLarge,
    padding: 16,
    gap: 14,
  },
  heroTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  heroText: {
    flex: 1,
    gap: 2,
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
  },
  listContent: {
    paddingBottom: OrchDimens.ListBottom,
  },
});
