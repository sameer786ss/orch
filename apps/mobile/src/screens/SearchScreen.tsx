import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchSearchField } from '../components/Fields';
import { OrchEmptyState } from '../components/Feedback';
import { OrchSectionLabel } from '../components/Rows';
import { RunsList, type RunsListEntry } from '../components/RunList';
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

export function SearchScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const threads = useSessionStore((s) => s.threads);
  const workspaces = useSessionStore((s) => s.workspaces);

  const [query, setQuery] = useState('');
  const trimmed = query.trim();

  const matchingWorkspaces = useMemo(() => {
    const q = trimmed.toLowerCase();
    if (!q) return [];
    return workspaces.filter((ws) => {
      const name = workspaceDisplayName(ws).toLowerCase();
      const secondary = workspaceSecondaryLabel(ws).toLowerCase();
      const repo = (ws.repoUrl || '').toLowerCase();
      return name.includes(q) || secondary.includes(q) || repo.includes(q);
    });
  }, [workspaces, trimmed]);

  const runItems = useMemo<RunsListEntry[]>(() => {
    const q = trimmed.toLowerCase();
    const list = !q
      ? threads.slice(0, 30)
      : threads.filter((t) => {
          const title = (t.title || '').toLowerCase();
          const ws = (t.workspaceLabel || '').toLowerCase();
          return title.includes(q) || ws.includes(q);
        });
    if (list.length === 0) return [];
    const items: RunsListEntry[] = [];
    if (matchingWorkspaces.length > 0) {
      items.push({ kind: 'header', key: 'hdr:runs', title: 'Runs' });
    }
    for (const thread of list) {
      items.push({ kind: 'row', key: thread.id, thread });
    }
    return items;
  }, [threads, trimmed, matchingWorkspaces.length]);

  const hasAnyResults = matchingWorkspaces.length > 0 || runItems.length > 0;

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.background, paddingBottom: insets.bottom },
      ]}
    >
      <View style={styles.searchWrap}>
        <OrchSearchField
          value={query}
          onChangeText={setQuery}
          placeholder="Search runs and workspaces"
          autoFocus
        />
      </View>

      <RunsList
        items={runItems}
        searchQuery={query}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        header={
          matchingWorkspaces.length > 0 ? (
            <View style={styles.wsSection}>
              <OrchSectionLabel
                text="Workspaces"
                style={styles.sectionHeader}
              />
              {matchingWorkspaces.map((ws) => (
                <Pressable
                  key={ws.workspaceUri}
                  onPress={() =>
                    navigation.navigate('Workspace', {
                      workspaceUri: ws.workspaceUri,
                    })
                  }
                  android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
                  style={styles.wsRow}
                >
                  {ws.repoUrl ? (
                    <GitHubIcon size={20} color={colors.onSurface} />
                  ) : (
                    <Symbol
                      glyph={Symbols.DeployedCode}
                      size={20}
                      color={colors.primary}
                    />
                  )}
                  <View style={styles.wsText}>
                    <Text
                      numberOfLines={1}
                      style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                    >
                      {workspaceDisplayName(ws)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        OrchTextStyles.bodySmall,
                        { color: colors.onSurfaceVariant },
                      ]}
                    >
                      {workspaceSecondaryLabel(ws)}
                    </Text>
                  </View>
                  <Symbol
                    glyph={Symbols.ChevronRight}
                    size={18}
                    color={colors.onSurfaceVariant}
                  />
                </Pressable>
              ))}
            </View>
          ) : null
        }
        empty={
          hasAnyResults ? null : (
            <OrchEmptyState
              glyph={Symbols.Search}
              title="No matching runs or workspaces"
              subtitle={
                trimmed
                  ? `Nothing matched "${trimmed}".`
                  : 'Your recent runs will appear here.'
              }
            />
          )
        }
        contentContainerStyle={styles.listContent}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  searchWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 4,
    paddingBottom: 10,
  },
  wsSection: {
    paddingBottom: 4,
  },
  sectionHeader: {
    paddingHorizontal: OrchDimens.PageGutter,
  },
  wsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingVertical: 11,
    borderRadius: OrchShapes.medium,
    overflow: 'hidden',
  },
  wsText: {
    flex: 1,
    gap: 2,
  },
  listContent: {
    paddingBottom: 24,
  },
});
