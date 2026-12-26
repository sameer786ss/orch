import React, { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import type { ThreadSummaryDto } from '@orch/api-client';
import { OrchSearchField } from '../components/Fields';
import { OrchEmptyState } from '../components/Feedback';
import { useNowMillis } from '../components/HomeChrome';
import { confirmDeleteThread, RunRowItem } from '../components/RunList';
import { OrchScaffold, OrchTopBar } from '../components/ScreenLayout';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { Symbols } from '../icons/Symbols';
import type { RootStackParamList } from '../navigation/types';
import { OrchDimens } from '../theme/theme';

export function SearchScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const threads = useSessionStore((s) => s.threads);
  const deleteThread = useChatStore((s) => s.deleteThread);

  const [query, setQuery] = useState('');
  const nowMs = useNowMillis(true, 30_000);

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
    <OrchScaffold
      applyBottomInset
      topBar={
        <OrchTopBar title="Search" onBack={() => navigation.goBack()} />
      }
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
    </OrchScaffold>
  );
}

const styles = StyleSheet.create({
  searchWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 10,
  },
  listContent: {
    paddingBottom: OrchDimens.ListBottom,
  },
});
