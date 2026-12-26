import React, { useCallback, useMemo, useState } from 'react';
import {
  Alert,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import type { WorkspaceRefDto } from '@orch/api-client';
import { formatRelativeIso } from '@orch/api-client/pure';
import { OrchEmptyState } from '../components/Feedback';
import { useIntervalTick } from '../components/Progress';
import { OrchSwipeToDelete } from '../components/Rows';
import { useSessionStore } from '../data/sessionStore';
import { GitHubIcon } from '../icons/BrandSvgs';
import { Symbol, Symbols } from '../icons/Symbols';
import type { RootStackParamList } from '../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '../utils/workspaceDisplay';

export function WorkspacesScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();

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
      Alert.alert(
        'Delete workspace?',
        `Removes "${workspaceDisplayName(ws)}" and all associated runs from your cloud sandbox.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: () => {
              void deleteWorkspace(ws.workspaceUri).catch(() => {});
            },
          },
        ],
      );
    },
    [deleteWorkspace],
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <FlashList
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
        renderItem={({ item }) => {
          const selected = item.workspaceUri === activeWorkspaceUri;
          const deleting = deletingWorkspaceUri === item.workspaceUri;
          const runCount = runCountByWs.get(item.workspaceUri) ?? 0;
          const relTime = formatRelativeIso(item.lastUsedAt, nowMs);

          return (
            <View style={styles.itemWrap}>
              <OrchSwipeToDelete
                enabled={!deleting}
                borderRadius={OrchShapes.large}
                onDelete={() => confirmDelete(item)}
              >
                <Pressable
                  disabled={deleting}
                  onPress={() => {
                    void setActiveWorkspaceUri(item.workspaceUri);
                    navigation.navigate('Workspace', {
                      workspaceUri: item.workspaceUri,
                    });
                  }}
                  onLongPress={() => confirmDelete(item)}
                  android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
                  style={[
                    styles.card,
                    {
                      backgroundColor: selected
                        ? colors.surfaceContainerHigh
                        : colors.surfaceContainer,
                      borderColor: selected ? colors.outline : 'transparent',
                      opacity: deleting ? 0.5 : 1,
                    },
                  ]}
                >
                  <View style={styles.cardInner}>
                    {item.repoUrl ? (
                      <GitHubIcon size={22} color={colors.onSurface} />
                    ) : (
                      <Symbol
                        glyph={Symbols.DeployedCode}
                        color={colors.primary}
                        size={22}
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
                </Pressable>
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
            onAction={() => navigation.navigate('NewWorkspaceSheet')}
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
          onPress={() => navigation.navigate('NewWorkspaceSheet')}
          android_ripple={{ color: `${colors.onPrimaryContainer}24`, foreground: true }}
          accessibilityRole="button"
          accessibilityLabel="New workspace"
          style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
        >
          <Symbol glyph={Symbols.Add} size={22} color={colors.onPrimaryContainer} />
          <Text
            style={[
              OrchTextStyles.labelLarge,
              { color: colors.onPrimaryContainer },
            ]}
          >
            New workspace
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
  itemWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    marginBottom: 8,
  },
  card: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: OrchShapes.large,
    borderWidth: 1,
    overflow: 'hidden',
  },
  cardInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  cardText: {
    flex: 1,
    gap: 2,
  },
  listContent: {
    paddingTop: 6,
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
