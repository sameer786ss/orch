import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import { OrchActionChip, OrchButton, OrchIconButton } from '../components/Actions';
import { OrchEmptyState } from '../components/Feedback';
import { useNowMillis } from '../components/HomeChrome';
import {
  RunActionSheets,
  RunRowItem,
  useRunRowActions,
} from '../components/RunList';
import { OrchSectionLabel } from '../components/Rows';
import { OrchScaffold, OrchTopBar } from '../components/ScreenLayout';
import { OrchConfirmSheet } from '../components/SheetLayout';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { GitHubIcon } from '../icons/BrandSvgs';
import { Symbols } from '../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '../utils/workspaceDisplay';

export function WorkspaceScreen({
  workspaceUri,
  onBack,
  onNewRun,
  onOpenThread,
  onOpenFiles,
  onOpenTerminal,
}: {
  workspaceUri: string;
  onBack: () => void;
  onNewRun: (workspaceUri: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenFiles: (workspaceUri: string) => void;
  onOpenTerminal: (workspaceUri: string) => void;
}) {
  const { colors } = useOrchTheme();
  const workspaces = useSessionStore((s) => s.workspaces);
  const threads = useSessionStore((s) => s.threads);
  const warmingWorkspaceUri = useSessionStore((s) => s.warmingWorkspaceUri);
  const warmWorkspace = useSessionStore((s) => s.warmWorkspace);
  const deleteWorkspace = useSessionStore((s) => s.deleteWorkspace);

  const deleteThread = useChatStore((s) => s.deleteThread);
  const renameThread = useChatStore((s) => s.renameThread);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const { actionState, setActionState, openActions, requestDelete } =
    useRunRowActions();
  const nowMs = useNowMillis(true, 30_000);

  const workspace = useMemo(
    () => workspaces.find((w) => w.workspaceUri === workspaceUri) ?? null,
    [workspaces, workspaceUri],
  );

  const wsThreads = useMemo(
    () => threads.filter((t) => t.workspaceUri === workspaceUri),
    [threads, workspaceUri],
  );

  if (!workspace) {
    return (
      <OrchScaffold topBar={<OrchTopBar title="Workspace" onBack={onBack} />}>
        <OrchEmptyState
          glyph={Symbols.FolderOpen}
          title="Workspace unavailable"
          subtitle="This workspace was deleted or is no longer available."
          actionLabel="Go back"
          onAction={onBack}
        />
      </OrchScaffold>
    );
  }

  const warming = warmingWorkspaceUri === workspace.workspaceUri;

  return (
    <OrchScaffold
      topBar={
        <OrchTopBar
          title={workspaceDisplayName(workspace)}
          onBack={onBack}
          actions={
            <OrchIconButton
              glyph={Symbols.Delete}
              color={colors.error}
              accessibilityLabel="Delete workspace"
              onPress={() => setConfirmDelete(true)}
            />
          }
        />
      }
    >
      <FlatList
        data={wsThreads}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={
          <View style={styles.headerBlock}>
            <Surface
              elevation={0}
              backgroundColor={colors.surfaceContainer}
              borderRadius={OrchShapes.extraLarge}
              style={styles.heroCard}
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
                  onPress={() => onNewRun(workspace.workspaceUri)}
                />
                <OrchActionChip
                  label="Files"
                  glyph={Symbols.FolderOpen}
                  onPress={() => onOpenFiles(workspace.workspaceUri)}
                />
                <OrchActionChip
                  label="Terminal"
                  glyph={Symbols.Terminal}
                  onPress={() => onOpenTerminal(workspace.workspaceUri)}
                />
                <OrchActionChip
                  label={warming ? 'Waking…' : 'Wake'}
                  glyph={Symbols.Refresh}
                  disabled={warming}
                  onPress={() => void warmWorkspace(workspace.workspaceUri)}
                />
              </View>
            </Surface>

            <OrchSectionLabel text="Runs in this workspace" />
          </View>
        }
        renderItem={({ item }) => (
          <RunRowItem
            thread={item}
            nowMs={nowMs}
            onPress={() => onOpenThread(item.id)}
            onLongPress={openActions}
            onRequestDelete={requestDelete}
          />
        )}
        ListEmptyComponent={
          <OrchEmptyState
            glyph={Symbols.Stacks}
            title="No runs here yet"
            subtitle="Start a run in this workspace to inspect or edit files."
            actionLabel="Start run"
            onAction={() => onNewRun(workspace.workspaceUri)}
          />
        }
        contentContainerStyle={
          wsThreads.length === 0 ? styles.emptyContainer : styles.listContent
        }
      />

      <RunActionSheets
        state={actionState}
        onChangeState={setActionState}
        onRename={(thread, title) => void renameThread(thread.id, title)}
        onDelete={(thread) => void deleteThread(thread.id)}
      />

      <OrchConfirmSheet
        visible={confirmDelete}
        title="Delete workspace?"
        body={`Removes "${workspaceDisplayName(workspace)}" and all associated runs from your sandbox.`}
        confirmLabel="Delete"
        confirmVariant="danger"
        onConfirm={() => {
          setConfirmDelete(false);
          void deleteWorkspace(workspace.workspaceUri).then(onBack);
        }}
        onDismiss={() => setConfirmDelete(false)}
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
  emptyContainer: {
    flexGrow: 1,
  },
});
