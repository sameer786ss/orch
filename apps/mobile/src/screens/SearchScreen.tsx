import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Boxes, ChevronRight, Search } from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EmptyState } from '@/components/EmptyState';
import { RunsList, type RunsListEntry } from '@/components/RunList';
import { SearchBar } from '@/components/SearchBar';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useSessionStore } from '@/data/sessionStore';
import { GitHubIcon } from '@/icons/BrandSvgs';
import { useAppTheme } from '@/lib/theme';
import type { RootStackParamList } from '@/navigation/types';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '@/utils/workspaceDisplay';

export function SearchScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useAppTheme();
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
      className="bg-background flex-1"
      style={{ paddingBottom: insets.bottom }}
    >
      <View className="px-5 pt-1 pb-2.5">
        <SearchBar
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
            <View className="pb-1">
              <View className="px-5 pt-3 pb-1.5">
                <Text className="text-muted-foreground text-sm font-semibold">
                  Workspaces
                </Text>
              </View>
              {matchingWorkspaces.map((ws) => (
                <Pressable
                  key={ws.workspaceUri}
                  onPress={() =>
                    navigation.navigate('Workspace', {
                      workspaceUri: ws.workspaceUri,
                    })
                  }
                  className="flex-row items-center gap-3 overflow-hidden rounded-md px-5 py-2.5 active:opacity-80"
                >
                  {ws.repoUrl ? (
                    <GitHubIcon size={20} color={colors.foreground} />
                  ) : (
                    <Icon as={Boxes} className="text-primary size-5" />
                  )}
                  <View className="flex-1 gap-0.5">
                    <Text
                      numberOfLines={1}
                      className="text-foreground text-[15px] font-semibold"
                    >
                      {workspaceDisplayName(ws)}
                    </Text>
                    <Text numberOfLines={1} className="text-muted-foreground text-xs">
                      {workspaceSecondaryLabel(ws)}
                    </Text>
                  </View>
                  <Icon as={ChevronRight} className="text-muted-foreground size-4.5" />
                </Pressable>
              ))}
            </View>
          ) : null
        }
        empty={
          hasAnyResults ? null : (
            <EmptyState
              icon={Search}
              title="No matching runs or workspaces"
              subtitle={
                trimmed
                  ? `Nothing matched "${trimmed}".`
                  : 'Your recent runs will appear here.'
              }
            />
          )
        }
        contentContainerStyle={{ paddingBottom: 24 }}
      />
    </View>
  );
}
