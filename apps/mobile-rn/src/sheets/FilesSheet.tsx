import type { DirEntryDto, FileSearchMatchDto } from "@orch/api-client";
import { FlashList } from "@shopify/flash-list";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Codicon, Codicons } from "../components/Codicon";
import { FileIcon } from "../components/FileIcon";
import {
  formatByteSize,
  OrchBanner,
  OrchBottomSheetModal,
  OrchCenteredShimmer,
  OrchEmptyMessage,
  OrchHeaderIconButton,
  OrchSearchBar,
  OrchSheetHeader,
} from "../components/OrchPrimitives";
import {
  listWorkspaceDir,
  normalizeWorkspaceUri,
  searchWorkspaceFiles,
} from "../state/workspaceStore";
import { OrchColors, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

export function FilesPanelContent({
  repoName,
  workspaceUri,
  onOpenFile,
  onDismiss,
}: {
  repoName: string;
  workspaceUri: string;
  onOpenFile: (path: string) => void;
  onDismiss: () => void;
}) {
  const normWs = normalizeWorkspaceUri(workspaceUri);
  const [currentPath, setCurrentPath] = useState("");
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<DirEntryDto[]>([]);
  const [searchHits, setSearchHits] = useState<FileSearchMatchDto[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDir = useCallback(
    async (dirPath: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listWorkspaceDir(normWs, dirPath);
        const sorted = [...res.entries].sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
        setEntries(sorted);
        setTruncated(res.truncated);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to list files");
      } finally {
        setLoading(false);
      }
    },
    [normWs],
  );

  useEffect(() => {
    setCurrentPath("");
    setQuery("");
  }, [normWs]);

  useEffect(() => {
    const clean = query.trim();
    if (!clean) {
      setSearchHits([]);
      void loadDir(currentPath);
      return;
    }

    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      void searchWorkspaceFiles(normWs, clean)
        .then((matches) => {
          if (cancelled) return;
          setSearchHits(matches);
          setError(null);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : "Search failed");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 220);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [currentPath, loadDir, normWs, query]);

  const navigateUp = () => {
    if (!currentPath) return;
    const parts = currentPath.split("/").filter(Boolean);
    parts.pop();
    setCurrentPath(parts.join("/"));
  };

  const isSearching = query.trim().length > 0;

  return (
    <View style={styles.panel}>
      <OrchSheetHeader
        title={repoName}
        subtitle={currentPath || "/"}
        onClose={onDismiss}
        trailing={
          currentPath && !isSearching ? (
            <OrchHeaderIconButton glyph={Codicons.ArrowUp} onPress={navigateUp} size={18} />
          ) : (
            <OrchHeaderIconButton
              glyph={Codicons.Refresh}
              onPress={() => void loadDir(currentPath)}
              size={18}
            />
          )
        }
      />

      <View style={styles.searchWrap}>
        <OrchSearchBar
          value={query}
          onChangeText={setQuery}
          placeholder="Search files & contents"
        />
        {error ? <OrchBanner text={error} isError /> : null}
        {truncated && !isSearching ? (
          <OrchBanner text="Showing first 5,000 entries. Use search to filter." />
        ) : null}
      </View>

      <View style={styles.listWrap}>
        {loading ? (
          <OrchCenteredShimmer />
        ) : isSearching ? (
          <FlashList
            data={searchHits}
            keyExtractor={(item, idx) => `${item.path}_${item.line ?? 0}_${idx}`}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={<OrchEmptyMessage text="No matching files" />}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => onOpenFile(item.path)}
                style={({ pressed }) => [styles.entryRow, pressed && { opacity: 0.75 }]}
              >
                <FileIcon name={item.path} size={18} />
                <View style={styles.entryMain}>
                  <Text style={styles.entryName} numberOfLines={1}>
                    {item.path}
                    {item.line != null ? `:${item.line}` : ""}
                  </Text>
                  {item.text ? (
                    <Text style={styles.entrySub} numberOfLines={1}>
                      {item.text.trim()}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            )}
          />
        ) : (
          <FlashList
            data={entries}
            keyExtractor={(item) => item.path}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={<OrchEmptyMessage text="Empty directory" />}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => {
                  if (item.isDir) {
                    setCurrentPath(item.path);
                  } else {
                    onOpenFile(item.path);
                  }
                }}
                style={({ pressed }) => [styles.entryRow, pressed && { opacity: 0.75 }]}
              >
                <FileIcon name={item.name} isDir={item.isDir} size={18} />
                <View style={styles.entryMain}>
                  <Text style={styles.entryName} numberOfLines={1}>
                    {item.name}
                  </Text>
                </View>
                {item.isDir ? (
                  <Codicon glyph={Codicons.ChevronRight} size={14} color={OrchColors.textSecondary} />
                ) : item.sizeBytes != null ? (
                  <Text style={styles.entrySize}>{formatByteSize(item.sizeBytes)}</Text>
                ) : null}
              </Pressable>
            )}
          />
        )}
      </View>
    </View>
  );
}

export function FilesSheet({
  visible,
  repoName,
  workspaceUri,
  onOpenFile,
  onDismiss,
}: {
  visible: boolean;
  repoName: string;
  workspaceUri: string;
  onOpenFile: (path: string) => void;
  onDismiss: () => void;
}) {
  return (
    <OrchBottomSheetModal visible={visible} onDismiss={onDismiss} snapPoints={["75%", "94%"]}>
      <FilesPanelContent
        repoName={repoName}
        workspaceUri={workspaceUri}
        onOpenFile={onOpenFile}
        onDismiss={onDismiss}
      />
    </OrchBottomSheetModal>
  );
}

const styles = StyleSheet.create({
  panel: {
    flex: 1,
  },
  searchWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 8,
  },
  listWrap: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 12,
    paddingBottom: 24,
  },
  entryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 11,
    borderRadius: OrchRadii.sm,
    borderBottomWidth: 1,
    borderBottomColor: OrchGlass.divider,
  },
  entryMain: {
    flex: 1,
    gap: 2,
  },
  entryName: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    color: OrchColors.textPrimary,
  },
  entrySub: {
    fontFamily: OrchFonts.mono,
    fontSize: 11,
    color: OrchColors.textSecondary,
  },
  entrySize: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
});
