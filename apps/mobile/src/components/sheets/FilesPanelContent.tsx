import type { DirEntryDto, FileSearchMatchDto } from '@orch/api-client';
import { basenameOfPath } from '@orch/api-client/pure';
import { FlashList } from '@shopify/flash-list';
import { ArrowUp, ChevronRight, FolderOpen, Search } from 'lucide-react-native';
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import {
  dirCacheKey,
  useWorkspaceFilesStore,
} from '@/data/workspaceFilesStore';
import { FileIcon } from '@/icons/FileIcon';
import { cn } from '@/lib/utils';
import { formatBytes } from '@/utils/formatting';
import { EmptyState } from '../EmptyState';
import { NoticeBanner } from '../NoticeBanner';
import { SearchBar } from '../SearchBar';
import { CenteredLoader } from '../StatusIndicators';

const EMPTY_ENTRIES: DirEntryDto[] = [];
const EMPTY_SEARCH: FileSearchMatchDto[] = [];

export function FilesPanelContent({
  workspaceUri,
  onOpenArtifact,
}: {
  workspaceUri: string;
  onOpenArtifact: (params: {
    path: string;
    title: string;
    workspaceUri: string;
  }) => void;
}) {
  const [currentDir, setCurrentDir] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    setCurrentDir('');
    setSearchQuery('');
  }, [workspaceUri]);

  const requestDir = currentDir || '.';
  const key = dirCacheKey(workspaceUri, requestDir);

  const entries = useWorkspaceFilesStore(
    (s) => s.entriesByDir[key] ?? EMPTY_ENTRIES,
  );
  const loading = useWorkspaceFilesStore((s) => Boolean(s.loadingByDir[key]));
  const error = useWorkspaceFilesStore((s) => s.errorByDir[key] ?? null);
  const truncated = useWorkspaceFilesStore((s) => Boolean(s.truncatedByDir[key]));
  const searchResults = useWorkspaceFilesStore(
    (s) => s.searchResults[workspaceUri] ?? EMPTY_SEARCH,
  );
  const searching = useWorkspaceFilesStore((s) =>
    Boolean(s.searchingByWs[workspaceUri]),
  );
  const loadWorkspaceDir = useWorkspaceFilesStore((s) => s.loadWorkspaceDir);
  const searchWorkspaceFiles = useWorkspaceFilesStore(
    (s) => s.searchWorkspaceFiles,
  );

  const isSearching = searchQuery.trim().length > 0;

  useEffect(() => {
    void loadWorkspaceDir(workspaceUri, requestDir);
  }, [workspaceUri, requestDir, loadWorkspaceDir]);

  useEffect(() => {
    if (!searchQuery.trim()) return;
    const t = setTimeout(() => {
      void searchWorkspaceFiles(workspaceUri, searchQuery);
    }, 180);
    return () => clearTimeout(t);
  }, [workspaceUri, searchQuery, searchWorkspaceFiles]);

  const segments = useMemo(
    () => (currentDir ? currentDir.split('/').filter(Boolean) : []),
    [currentDir],
  );

  const handleUp = () => {
    if (segments.length <= 1) {
      setCurrentDir('');
    } else {
      setCurrentDir(segments.slice(0, -1).join('/'));
    }
  };

  return (
    <View className="flex-1">
      <View className="px-5 pb-2">
        <SearchBar
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search files or content"
        />
      </View>

      {!isSearching ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="mb-1 grow-0"
          contentContainerClassName="items-center gap-1 px-5"
        >
          {segments.length > 0 ? (
            <Pressable
              onPress={handleUp}
              accessibilityRole="button"
              accessibilityLabel="Up one folder"
              className="bg-surface-high flex-row items-center rounded-full px-2.5 py-1.5 active:opacity-80"
            >
              <Icon as={ArrowUp} className="text-foreground size-3.5" />
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => setCurrentDir('')}
            className={cn(
              'flex-row items-center gap-1 rounded-full px-2.5 py-1.5 active:opacity-80',
              !currentDir ? 'bg-surface-highest' : 'bg-card'
            )}
          >
            <Icon as={FolderOpen} className="text-foreground size-3.5" />
            <Text className="text-foreground text-xs font-medium">root</Text>
          </Pressable>
          {segments.map((seg, idx) => {
            const targetPath = segments.slice(0, idx + 1).join('/');
            const active = idx === segments.length - 1;
            return (
              <React.Fragment key={targetPath}>
                <Icon as={ChevronRight} className="text-muted-foreground size-3.5" />
                <Pressable
                  onPress={() => setCurrentDir(targetPath)}
                  className={cn(
                    'flex-row items-center rounded-full px-2.5 py-1.5 active:opacity-80',
                    active ? 'bg-surface-highest' : 'bg-card'
                  )}
                >
                  <Text className="text-foreground text-xs font-medium">{seg}</Text>
                </Pressable>
              </React.Fragment>
            );
          })}
        </ScrollView>
      ) : null}

      {error && !isSearching ? (
        <View className="px-5 pb-2">
          <NoticeBanner
            message={error}
            tone="error"
            actionLabel="Retry"
            onAction={() => void loadWorkspaceDir(workspaceUri, requestDir, true)}
          />
        </View>
      ) : null}

      {truncated && !isSearching ? (
        <View className="px-5 pb-2">
          <NoticeBanner
            tone="info"
            message="Showing partial directory listing; use search for deeper matches."
          />
        </View>
      ) : null}

      {loading && entries.length === 0 && !isSearching ? (
        <CenteredLoader />
      ) : isSearching ? (
        searching && searchResults.length === 0 ? (
          <CenteredLoader />
        ) : (
          <FlashList
            data={searchResults}
            keyExtractor={(item, idx) => `${item.path}:${item.line ?? 0}:${idx}`}
            renderItem={({ item }) => {
              const name = basenameOfPath(item.path) || item.path;
              return (
                <Pressable
                  onPress={() =>
                    onOpenArtifact({
                      path: item.path,
                      title: name,
                      workspaceUri,
                    })
                  }
                  className="px-5 py-2.5 active:opacity-80"
                >
                  <View className="flex-row items-center gap-3">
                    <FileIcon name={name} size={20} />
                    <View className="flex-1 gap-0.5">
                      <Text
                        numberOfLines={1}
                        className="text-foreground text-[15px] font-semibold"
                      >
                        {item.path}
                        {item.line != null ? `:${item.line}` : ''}
                      </Text>
                      {item.text ? (
                        <Text numberOfLines={1} className="text-muted-foreground text-xs">
                          {item.text.trim()}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                </Pressable>
              );
            }}
            ListEmptyComponent={
              <EmptyState
                icon={Search}
                title="No matching files"
                subtitle={`No files or lines matched "${searchQuery.trim()}".`}
              />
            }
            contentContainerStyle={{ paddingBottom: 24 }}
          />
        )
      ) : (
        <FlashList
          data={entries}
          keyExtractor={(item) => item.path}
          refreshControl={
            <RefreshControl
              refreshing={loading && entries.length > 0}
              onRefresh={() => void loadWorkspaceDir(workspaceUri, requestDir, true)}
              tintColorClassName="text-primary"
              colorsClassName="text-primary"
            />
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() => {
                if (item.isDir) {
                  setCurrentDir(item.path);
                } else {
                  onOpenArtifact({
                    path: item.path,
                    title: item.name,
                    workspaceUri,
                  });
                }
              }}
              className="px-5 py-2.5 active:opacity-80"
            >
              <View className="flex-row items-center gap-3">
                <FileIcon name={item.name} isDir={item.isDir} size={20} />
                <View className="flex-1">
                  <Text
                    numberOfLines={1}
                    className="text-foreground text-[15px] font-semibold"
                  >
                    {item.name}
                  </Text>
                </View>
                {!item.isDir && item.sizeBytes != null ? (
                  <Text className="text-muted-foreground text-xs">
                    {formatBytes(item.sizeBytes)}
                  </Text>
                ) : item.isDir ? (
                  <Icon as={ChevronRight} className="text-muted-foreground size-4.5" />
                ) : null}
              </View>
            </Pressable>
          )}
          ListEmptyComponent={
            <EmptyState
              icon={FolderOpen}
              title="Directory is empty"
              subtitle="Pull down to refresh files."
            />
          }
          contentContainerStyle={{ paddingBottom: 24 }}
        />
      )}
    </View>
  );
}
