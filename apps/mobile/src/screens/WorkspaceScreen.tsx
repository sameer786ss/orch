import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import type { WorkspaceRefDto } from '@orch/api-client';
import { OrchActionChip, OrchButton, OrchIconButton } from '../components/Actions';
import { OrchEmptyState } from '../components/Feedback';
import { useNowMillis } from '../components/HomeChrome';
import { RunRowItem } from '../components/RunList';
import { OrchSectionLabel } from '../components/Rows';
import { OrchScaffold, OrchTopBar } from '../components/ScreenLayout';
import { OrchConfirmSheet } from '../components/SheetLayout';
import { useAppStore } from '../data/appStore';
import { GitHubIcon } from '../icons/BrandSvgs';
import { Symbols } from '../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '../utils/workspaceDisplay';

export function WorkspaceScreen({
  workspace,
  onBack,
  onNewRun,
  onOpenThread,
  onOpenFiles,
  onOpenTerminal,
}: {
  workspace: WorkspaceRefDto;
  onBack: () => void;
  onNewRun: (workspaceUri: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenFiles: (workspaceUri: string) => void;
  onOpenTerminal: (workspaceUri: string) => void;
}) {
  const { colors } = useOrchTheme();
  const {
    threads,
    warmingWorkspaceUri,
    warmWorkspace,
    deleteWorkspace,
    deleteThread,
    renameThread,
  } = useAppStore();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nowMs = useNowMillis(true, 30_000);

  const wsThreads = useMemo(
    () => threads.filter((t) => t.workspaceUri === workspace.workspaceUri),
    [threads, workspace.workspaceUri],
  );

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
            onRename={(title) => void renameThread(item.id, title)}
            onDelete={() => void deleteThread(item.id)}
          />
        )}
        ListEmptyComponent={
          <OrchEmptyState
            glyph={Symbols.Forum}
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
