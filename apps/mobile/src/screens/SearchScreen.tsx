import React, { useMemo, useState } from 'react';
import { FlatList, StyleSheet, View } from 'react-native';
import { OrchSearchField } from '../components/Fields';
import { OrchEmptyState } from '../components/Feedback';
import { useNowMillis } from '../components/HomeChrome';
import {
  RunActionSheets,
  RunRowItem,
  useRunRowActions,
} from '../components/RunList';
import { OrchScaffold, OrchTopBar } from '../components/ScreenLayout';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { Symbols } from '../icons/Symbols';
import { OrchDimens } from '../theme/theme';

export function SearchScreen({
  onBack,
  onOpenThread,
}: {
  onBack: () => void;
  onOpenThread: (threadId: string) => void;
}) {
  const threads = useSessionStore((s) => s.threads);
  const deleteThread = useChatStore((s) => s.deleteThread);
  const renameThread = useChatStore((s) => s.renameThread);

  const [query, setQuery] = useState('');
  const nowMs = useNowMillis(true, 30_000);
  const { actionState, setActionState, openActions, requestDelete } =
    useRunRowActions();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return threads.slice(0, 30);
    return threads.filter((t) => {
      const title = (t.title || '').toLowerCase();
      const ws = (t.workspaceLabel || '').toLowerCase();
      return title.includes(q) || ws.includes(q);
    });
  }, [threads, query]);

  return (
    <OrchScaffold topBar={<OrchTopBar title="Search" onBack={onBack} />}>
      <View style={styles.searchWrap}>
        <OrchSearchField
          value={query}
          onChangeText={setQuery}
          placeholder="Search runs and workspaces"
          autoFocus
        />
      </View>

      <FlatList
        data={filtered}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <RunRowItem
            thread={item}
            nowMs={nowMs}
            searchQuery={query}
            onPress={() => onOpenThread(item.id)}
            onLongPress={openActions}
            onRequestDelete={requestDelete}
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
        contentContainerStyle={
          filtered.length === 0 ? styles.emptyContainer : styles.listContent
        }
      />

      <RunActionSheets
        state={actionState}
        onChangeState={setActionState}
        onRename={(thread, title) => void renameThread(thread.id, title)}
        onDelete={(thread) => void deleteThread(thread.id)}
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
  emptyContainer: {
    flexGrow: 1,
  },
});
