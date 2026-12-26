import React, { useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { FlashList } from '@shopify/flash-list';
import type { DirEntryDto, FileSearchMatchDto } from '@orch/api-client';
import { basenameOfPath } from '@orch/api-client/pure';
import { OrchSearchField } from '../Fields';
import { OrchEmptyState, OrchNotice } from '../Feedback';
import { OrchCenteredLoader } from '../Progress';
import {
  dirCacheKey,
  useWorkspaceFilesStore,
} from '../../data/workspaceFilesStore';
import { FileIcon } from '../../icons/FileIcon';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { formatBytes } from '../../utils/formatting';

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
  const { colors } = useOrchTheme();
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
    <View style={styles.root}>
      <View style={styles.searchWrap}>
        <OrchSearchField
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search files or content"
        />
      </View>

      {!isSearching ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.crumbsBar}
          contentContainerStyle={styles.crumbsContent}
        >
          {segments.length > 0 ? (
            <Pressable
              onPress={handleUp}
              android_ripple={{ color: `${colors.onSurface}1F` }}
              accessibilityRole="button"
              accessibilityLabel="Up one folder"
              style={[
                styles.crumbChip,
                { backgroundColor: colors.surfaceContainerHigh },
              ]}
            >
              <Symbol glyph={Symbols.ArrowUpward} size={14} color={colors.onSurface} />
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => setCurrentDir('')}
            android_ripple={{ color: `${colors.onSurface}1F` }}
            style={[
              styles.crumbChip,
              {
                backgroundColor: !currentDir
                  ? colors.surfaceContainerHighest
                  : colors.surfaceContainer,
              },
            ]}
          >
            <Symbol glyph={Symbols.FolderOpen} size={15} color={colors.onSurface} />
            <Text style={[OrchTextStyles.labelSmall, { color: colors.onSurface }]}>
              root
            </Text>
          </Pressable>
          {segments.map((seg, idx) => {
            const targetPath = segments.slice(0, idx + 1).join('/');
            const active = idx === segments.length - 1;
            return (
              <React.Fragment key={targetPath}>
                <Symbol
                  glyph={Symbols.ChevronRight}
                  size={15}
                  color={colors.onSurfaceVariant}
                />
                <Pressable
                  onPress={() => setCurrentDir(targetPath)}
                  android_ripple={{ color: `${colors.onSurface}1F` }}
                  style={[
                    styles.crumbChip,
                    {
                      backgroundColor: active
                        ? colors.surfaceContainerHighest
                        : colors.surfaceContainer,
                    },
                  ]}
                >
                  <Text
                    style={[OrchTextStyles.labelSmall, { color: colors.onSurface }]}
                  >
                    {seg}
                  </Text>
                </Pressable>
              </React.Fragment>
            );
          })}
        </ScrollView>
      ) : null}

      {error && !isSearching ? (
        <View style={styles.noticeWrap}>
          <OrchNotice
            message={error}
            tone="error"
            actionLabel="Retry"
            onAction={() => void loadWorkspaceDir(workspaceUri, requestDir)}
          />
        </View>
      ) : null}

      {truncated && !isSearching ? (
        <View style={styles.noticeWrap}>
          <OrchNotice
            tone="info"
            message="Showing partial directory listing; use search for deeper matches."
          />
        </View>
      ) : null}

      {loading && entries.length === 0 && !isSearching ? (
        <OrchCenteredLoader />
      ) : isSearching ? (
        searching && searchResults.length === 0 ? (
          <OrchCenteredLoader />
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
                  android_ripple={{ color: `${colors.onSurface}18` }}
                  style={styles.row}
                >
                  <View style={styles.rowInner}>
                    <FileIcon name={name} size={20} />
                    <View style={styles.rowText}>
                      <Text
                        numberOfLines={1}
                        style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                      >
                        {item.path}
                        {item.line != null ? `:${item.line}` : ''}
                      </Text>
                      {item.text ? (
                        <Text
                          numberOfLines={1}
                          style={[
                            OrchTextStyles.bodySmall,
                            { color: colors.onSurfaceVariant },
                          ]}
                        >
                          {item.text.trim()}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                </Pressable>
              );
            }}
            ListEmptyComponent={
              <OrchEmptyState
                glyph={Symbols.Search}
                title="No matching files"
                subtitle={`No files or lines matched "${searchQuery.trim()}".`}
              />
            }
            contentContainerStyle={styles.listContent}
          />
        )
      ) : (
        <FlashList
          data={entries}
          keyExtractor={(item) => item.path}
          refreshControl={
            <RefreshControl
              refreshing={loading && entries.length > 0}
              onRefresh={() => void loadWorkspaceDir(workspaceUri, requestDir)}
              tintColor={colors.primary}
              colors={[colors.primary]}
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
              android_ripple={{ color: `${colors.onSurface}18` }}
              style={styles.row}
            >
              <View style={styles.rowInner}>
                {item.isDir ? (
                  <Symbol
                    glyph={Symbols.FolderOpen}
                    size={21}
                    color={colors.primary}
                    filled
                  />
                ) : (
                  <FileIcon name={item.name} size={20} />
                )}
                <View style={styles.rowText}>
                  <Text
                    numberOfLines={1}
                    style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                  >
                    {item.name}
                  </Text>
                </View>
                {!item.isDir && item.sizeBytes != null ? (
                  <Text
                    style={[
                      OrchTextStyles.labelSmall,
                      { color: colors.onSurfaceVariant },
                    ]}
                  >
                    {formatBytes(item.sizeBytes)}
                  </Text>
                ) : item.isDir ? (
                  <Symbol
                    glyph={Symbols.ChevronRight}
                    size={18}
                    color={colors.onSurfaceVariant}
                  />
                ) : null}
              </View>
            </Pressable>
          )}
          ListEmptyComponent={
            <OrchEmptyState
              glyph={Symbols.FolderOpen}
              title="Directory is empty"
              subtitle="Pull down to refresh files."
            />
          }
          contentContainerStyle={styles.listContent}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  searchWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 8,
  },
  noticeWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 8,
  },
  crumbsBar: {
    flexGrow: 0,
    marginBottom: 4,
  },
  crumbsContent: {
    paddingHorizontal: OrchDimens.PageGutter,
    alignItems: 'center',
    gap: 4,
  },
  crumbChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: OrchShapes.extraExtraLarge,
    overflow: 'hidden',
  },
  row: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingVertical: 11,
  },
  rowInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  listContent: {
    paddingBottom: 24,
  },
});
