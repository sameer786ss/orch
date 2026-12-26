import React, { useMemo, useState } from 'react';
import { FlatList, RefreshControl, StyleSheet, View } from 'react-native';
import { Text, TouchableRipple } from 'react-native-paper';
import type { WorkspaceRefDto } from '@orch/api-client';
import { formatRelativeIso } from '@orch/api-client/pure';
import { OrchButton } from '../components/Actions';
import { OrchEmptyState } from '../components/Feedback';
import { LargeTitle, LauncherPill, useNowMillis } from '../components/HomeChrome';
import { OrchTile } from '../components/Identity';
import { OrchSwipeToDelete } from '../components/Rows';
import { OrchConfirmSheet } from '../components/SheetLayout';
import { useSessionStore } from '../data/sessionStore';
import { GitHubIcon } from '../icons/BrandSvgs';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { stackPosition, stackShape } from '../utils/stackShapes';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '../utils/workspaceDisplay';

export function WorkspacesScreen({
  onOpenWorkspace,
  onNewWorkspace,
  onStartNewRun,
}: {
  onOpenWorkspace: (ws: WorkspaceRefDto) => void;
  onNewWorkspace: () => void;
  onStartNewRun: () => void;
}) {
  const { colors } = useOrchTheme();
  const workspaces = useSessionStore((s) => s.workspaces);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const threads = useSessionStore((s) => s.threads);
  const refreshWorkspaces = useSessionStore((s) => s.refreshWorkspaces);
  const deleteWorkspace = useSessionStore((s) => s.deleteWorkspace);
  const setActiveWorkspaceUri = useSessionStore((s) => s.setActiveWorkspaceUri);

  const [refreshing, setRefreshing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WorkspaceRefDto | null>(null);
  const nowMs = useNowMillis(workspaces.length > 0, 60_000);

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

  return (
    <View style={styles.root}>
      <FlatList
        data={workspaces}
        keyExtractor={(item) => item.workspaceUri}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        ListHeaderComponent={
          <LargeTitle
            title="Workspaces"
            trailing={
              <OrchButton
                label="New"
                variant="tonal"
                glyph={Symbols.Add}
                size="extra-small"
                onPress={onNewWorkspace}
              />
            }
          />
        }
        renderItem={({ item, index }) => {
          const pos = stackPosition(index, workspaces.length);
          const radii = stackShape(pos);
          const selected = item.workspaceUri === activeWorkspaceUri;
          const runCount = runCountByWs.get(item.workspaceUri) ?? 0;
          const relTime = formatRelativeIso(item.lastUsedAt, nowMs);

          return (
            <View style={styles.itemWrap}>
              <OrchSwipeToDelete onDelete={() => setDeleteTarget(item)}>
                <TouchableRipple
                  onPress={() => {
                    void setActiveWorkspaceUri(item.workspaceUri);
                    onOpenWorkspace(item);
                  }}
                  style={[
                    styles.card,
                    radii,
                    {
                      backgroundColor: selected
                        ? colors.surfaceContainerHigh
                        : colors.surfaceContainer,
                      borderColor: selected ? colors.outline : 'transparent',
                    },
                  ]}
                >
                  <View style={styles.cardInner}>
                    {item.repoUrl ? (
                      <View
                        style={[
                          styles.tileBox,
                          { backgroundColor: colors.surfaceContainerHighest },
                        ]}
                      >
                        <GitHubIcon size={20} color={colors.onSurface} />
                      </View>
                    ) : (
                      <OrchTile
                        glyph={Symbols.DeployedCode}
                        color={colors.primary}
                        size={40}
                      />
                    )}
                    <View style={styles.cardText}>
                      <Text
                        numberOfLines={1}
                        style={[
                          OrchTextStyles.titleSmall,
                          { color: colors.onSurface },
                        ]}
                      >
                        {workspaceDisplayName(item)}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          OrchTextStyles.bodySmall,
                          { color: colors.onSurfaceVariant },
                        ]}
                      >
                        {workspaceSecondaryLabel(item)} · {runCount} run
                        {runCount === 1 ? '' : 's'} · {relTime}
                      </Text>
                    </View>
                    {selected ? (
                      <Symbol
                        glyph={Symbols.CheckCircle}
                        size={20}
                        color={colors.primary}
                        filled
                      />
                    ) : (
                      <Symbol
                        glyph={Symbols.ChevronRight}
                        size={18}
                        color={colors.onSurfaceVariant}
                      />
                    )}
                  </View>
                </TouchableRipple>
              </OrchSwipeToDelete>
            </View>
          );
        }}
        ListEmptyComponent={
          <OrchEmptyState
            glyph={Symbols.DeployedCode}
            title="No workspaces yet"
            subtitle="Create a cloud sandbox or clone a GitHub repository."
            actionLabel="New workspace"
            onAction={onNewWorkspace}
          />
        }
        contentContainerStyle={
          workspaces.length === 0 ? styles.emptyContainer : styles.listContent
        }
      />

      <LauncherPill
        placeholder="Ask Orch anything…"
        onPress={onStartNewRun}
        onAttachPress={onStartNewRun}
      />

      <OrchConfirmSheet
        visible={Boolean(deleteTarget)}
        title="Delete workspace?"
        body={
          deleteTarget
            ? `Removes "${workspaceDisplayName(deleteTarget)}" and all associated runs from your cloud sandbox.`
            : undefined
        }
        confirmLabel="Delete"
        confirmVariant="danger"
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) void deleteWorkspace(target.workspaceUri);
        }}
        onDismiss={() => setDeleteTarget(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  itemWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    marginBottom: 4,
  },
  card: {
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  cardInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  tileBox: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardText: {
    flex: 1,
    gap: 2,
  },
  listContent: {
    paddingBottom: OrchDimens.ListBottom,
  },
  emptyContainer: {
    flexGrow: 1,
  },
});
