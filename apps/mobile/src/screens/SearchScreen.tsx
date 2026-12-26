import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ThreadSummaryDto } from '@orch/api-client';
import { OrchSearchField } from '../components/Fields';
import { OrchEmptyState } from '../components/Feedback';
import { useIntervalTick } from '../components/Progress';
import { confirmDeleteThread, RunRowItem } from '../components/RunList';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { Symbols } from '../icons/Symbols';
import type { RootStackParamList } from '../navigation/types';
import { OrchDimens, useOrchTheme } from '../theme/theme';

export function SearchScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const threads = useSessionStore((s) => s.threads);
  const deleteThread = useChatStore((s) => s.deleteThread);

  const [query, setQuery] = useState('');
  const nowMs = useIntervalTick(true, 30_000);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return threads.slice(0, 30);
    return threads.filter((t) => {
      const title = (t.title || '').toLowerCase();
      const ws = (t.workspaceLabel || '').toLowerCase();
      return title.includes(q) || ws.includes(q);
    });
  }, [threads, query]);

  const handleLongPress = useCallback(
    (thread: ThreadSummaryDto) => {
      navigation.navigate('RunActionsSheet', { thread });
    },
    [navigation],
  );

  const handleRequestDelete = useCallback(
    (thread: ThreadSummaryDto) => {
      confirmDeleteThread(thread, (target) => {
        void deleteThread(target.id);
      });
    },
    [deleteThread],
  );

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

      <FlashList
        data={filtered}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        renderItem={({ item }) => (
          <RunRowItem
            thread={item}
            nowMs={nowMs}
            searchQuery={query}
            onPress={() => navigation.navigate('Chat', { threadId: item.id })}
            onLongPress={handleLongPress}
            onRequestDelete={handleRequestDelete}
          />
        )}
        ListEmptyComponent={
          <OrchEmptyState
            glyph={Symbols.Search}
            title="No matching runs"
            subtitle={
              query.trim()
                ? `Nothing matched "${query.trim()}".`
                : 'Your recent runs will appear here.'
            }
          />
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
  listContent: {
    paddingBottom: 24,
  },
});
