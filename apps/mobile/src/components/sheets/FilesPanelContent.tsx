import React, { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { Text, TouchableRipple } from 'react-native-paper';
import { OrchSearchField } from '../Fields';
import { OrchEmptyState } from '../Feedback';
import { OrchCenteredLoader } from '../Progress';
import { useAppStore } from '../../data/appStore';
import { FileIcon } from '../../icons/FileIcon';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import { formatBytes } from '../../utils/formatting';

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
  const {
    workspaceEntries,
    workspaceFilesLoading,
    workspaceFileSearch,
    loadWorkspaceDir,
    searchWorkspaceFiles,
  } = useAppStore();

  const [currentDir, setCurrentDir] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const key = currentDir ? `${workspaceUri}::${currentDir}` : workspaceUri;
  const entries = workspaceEntries[key] ?? [];
  const loading = Boolean(workspaceFilesLoading[key]);
  const searchResults = workspaceFileSearch[workspaceUri] ?? [];
  const isSearching = searchQuery.trim().length > 0;

  useEffect(() => {
    void loadWorkspaceDir(workspaceUri, currentDir || undefined);
  }, [workspaceUri, currentDir, loadWorkspaceDir]);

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
          <Pressable
            onPress={() => setCurrentDir('')}
            style={[
              styles.crumbChip,
              {
                backgroundColor: !currentDir
                  ? colors.surfaceContainerHighest
                  : colors.surfaceContainer,
              },
            ]}
          >
            <Symbol glyph={Symbols.Home} size={15} color={colors.onSurface} />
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

      {loading && entries.length === 0 && !isSearching ? (
        <OrchCenteredLoader />
      ) : isSearching ? (
        <FlatList
          data={searchResults}
          keyExtractor={(item, idx) => `${item.path}:${item.line ?? 0}:${idx}`}
          renderItem={({ item }) => {
            const name = item.path.split('/').pop() || item.path;
            return (
              <TouchableRipple
                onPress={() =>
                  onOpenArtifact({
                    path: item.path,
                    title: name,
                    workspaceUri,
                  })
                }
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
              </TouchableRipple>
            );
          }}
          ListEmptyComponent={
            <OrchEmptyState
              glyph={Symbols.Search}
              title="No matching files"
              subtitle={`No files or lines matched "${searchQuery.trim()}".`}
            />
          }
          contentContainerStyle={
            searchResults.length === 0 ? styles.emptyContainer : styles.listContent
          }
        />
      ) : (
        <FlatList
          data={entries}
          keyExtractor={(item) => item.path}
          refreshControl={
            <RefreshControl
              refreshing={loading && entries.length > 0}
              onRefresh={() =>
                void loadWorkspaceDir(workspaceUri, currentDir || undefined)
              }
              tintColor={colors.primary}
              colors={[colors.primary]}
            />
          }
          renderItem={({ item }) => (
            <TouchableRipple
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
              style={styles.row}
            >
              <View style={styles.rowInner}>
                {item.isDir ? (
                  <Symbol
                    glyph={Symbols.Folder}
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
            </TouchableRipple>
          )}
          ListEmptyComponent={
            <OrchEmptyState
              glyph={Symbols.FolderOpen}
              title="Directory is empty"
              subtitle="Pull down to refresh files."
            />
          }
          contentContainerStyle={
            entries.length === 0 ? styles.emptyContainer : styles.listContent
          }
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
  emptyContainer: {
    flexGrow: 1,
  },
});
