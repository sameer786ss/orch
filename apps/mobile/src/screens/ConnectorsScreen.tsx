import type { ComposioToolkitDto } from "@orch/api-client";
import { FlashList } from "@shopify/flash-list";
import { Image } from "expo-image";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientBackdrop } from "../components/AmbientBackdrop";
import { Codicon, CodiconLoading, Codicons } from "../components/Codicon";
import {
  OrchActionChip,
  OrchAlertDialog,
  OrchBanner,
  OrchCenteredShimmer,
  OrchEmptyMessage,
  OrchHeaderIconButton,
  OrchSearchBar,
} from "../components/OrchPrimitives";
import {
  connectorCategories,
  formatCategoryLabel,
  useConnectToolkitMutation,
  useConnectorErrorStore,
  useConnectorsQuery,
  useDisconnectToolkitMutation,
} from "../state/connectorsStore";
import { OrchColors, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

export function ConnectorsScreen({ onBack }: { onBack: () => void }) {
  const insets = useSafeAreaInsets();
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [pendingDisconnect, setPendingDisconnect] = useState<ComposioToolkitDto | null>(null);

  const { data: toolkits = [], isLoading, isFetching, error, refetch } = useConnectorsQuery(true);
  const oauthError = useConnectorErrorStore((s) => s.error);
  const busySlugs = useConnectorErrorStore((s) => s.busySlugs);
  const connectMutation = useConnectToolkitMutation();
  const disconnectMutation = useDisconnectToolkitMutation();

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of toolkits) {
      for (const cat of connectorCategories(item)) {
        counts.set(cat, (counts.get(cat) ?? 0) + 1);
      }
    }
    return [
      { id: "all", label: "All", count: toolkits.length },
      ...Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([id, count]) => ({ id, label: formatCategoryLabel(id), count })),
    ];
  }, [toolkits]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return toolkits.filter((item) => {
      if (selectedCategory !== "all" && !connectorCategories(item).includes(selectedCategory)) {
        return false;
      }
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.slug.toLowerCase().includes(q)
      );
    });
  }, [toolkits, selectedCategory, search]);

  const activeError = oauthError || (error instanceof Error ? error.message : null);

  return (
    <View style={styles.root}>
      <AmbientBackdrop intensity={0.7} />

      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <OrchHeaderIconButton glyph={Codicons.ArrowLeft} onPress={onBack} />
        <Text style={styles.headerTitle}>Connectors</Text>
        <OrchHeaderIconButton
          glyph={Codicons.Refresh}
          disabled={isFetching}
          onPress={() => void refetch()}
        />
      </View>

      <View style={styles.filtersWrap}>
        <OrchSearchBar
          value={search}
          onChangeText={setSearch}
          placeholder="Search integrations"
        />

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipsRow}
        >
          {categories.map((cat) => (
            <OrchActionChip
              key={cat.id}
              label={`${cat.label} (${cat.count})`}
              selected={selectedCategory === cat.id}
              onPress={() => setSelectedCategory(cat.id)}
            />
          ))}
        </ScrollView>

        {activeError ? <OrchBanner text={activeError} isError /> : null}
      </View>

      <View style={styles.listWrap}>
        {isLoading && toolkits.length === 0 ? (
          <OrchCenteredShimmer />
        ) : (
          <FlashList
            data={filtered}
            keyExtractor={(item) => item.slug}
            contentContainerStyle={{
              paddingHorizontal: 16,
              paddingBottom: insets.bottom + 24,
            }}
            ListEmptyComponent={
              <OrchEmptyMessage
                text="No connectors found"
                subtitle="Try clearing your search or category filter."
              />
            }
            renderItem={({ item }) => {
              const busy = Boolean(busySlugs[item.slug]);
              return (
                <View
                  style={[
                    styles.card,
                    item.connected && { borderColor: OrchGlass.connectedBorder },
                  ]}
                >
                  <View style={styles.cardTop}>
                    {item.logo ? (
                      <Image
                        source={{ uri: item.logo }}
                        style={styles.logo}
                        contentFit="contain"
                      />
                    ) : (
                      <View style={styles.logoFallback}>
                        <Codicon glyph={Codicons.Extensions} size={18} color={OrchColors.textSecondary} />
                      </View>
                    )}
                    <View style={styles.cardMeta}>
                      <Text style={styles.cardName} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.cardDesc} numberOfLines={2}>
                        {item.description}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.cardActions}>
                    {item.connected ? (
                      <View style={styles.connectedBadge}>
                        <Codicon glyph={Codicons.Check} size={13} color={OrchColors.success} />
                        <Text style={styles.connectedText}>Connected</Text>
                      </View>
                    ) : (
                      <View />
                    )}

                    <Pressable
                      disabled={busy}
                      onPress={() => {
                        if (item.connected && item.connectionId) {
                          setPendingDisconnect(item);
                        } else {
                          connectMutation.mutate(item.slug);
                        }
                      }}
                      style={({ pressed }) => [
                        styles.connectBtn,
                        item.connected ? styles.disconnectBtn : styles.connectBtnPrimary,
                        busy && { opacity: 0.6 },
                        pressed && !busy && { opacity: 0.8 },
                      ]}
                    >
                      {busy ? (
                        <CodiconLoading
                          size={14}
                          color={item.connected ? OrchColors.textPrimary : OrchColors.background}
                        />
                      ) : (
                        <Text
                          style={[
                            styles.connectBtnText,
                            {
                              color: item.connected
                                ? OrchColors.textPrimary
                                : OrchColors.background,
                            },
                          ]}
                        >
                          {item.connected ? "Disconnect" : "Connect"}
                        </Text>
                      )}
                    </Pressable>
                  </View>
                </View>
              );
            }}
          />
        )}
      </View>

      <OrchAlertDialog
        visible={pendingDisconnect !== null}
        title={`Disconnect ${pendingDisconnect?.name ?? ""}?`}
        message="Orch will no longer be able to use tools from this account until you reconnect."
        confirmLabel="Disconnect"
        confirmColor={OrchColors.error}
        onDismiss={() => setPendingDisconnect(null)}
        onConfirm={() => {
          if (pendingDisconnect?.connectionId) {
            disconnectMutation.mutate({
              slug: pendingDisconnect.slug,
              connectionId: pendingDisconnect.connectionId,
            });
          }
          setPendingDisconnect(null);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: OrchColors.background,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: OrchGlass.divider,
    gap: 8,
  },
  headerTitle: {
    flex: 1,
    fontFamily: OrchFonts.display,
    fontSize: 19,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  filtersWrap: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    gap: 10,
  },
  chipsRow: {
    gap: 8,
    paddingVertical: 2,
  },
  listWrap: {
    flex: 1,
  },
  card: {
    borderRadius: OrchRadii.lg,
    backgroundColor: "rgba(28, 26, 25, 0.78)",
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    padding: 14,
    gap: 12,
    marginBottom: 10,
  },
  cardTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  logo: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: OrchColors.surfaceRaised,
  },
  logoFallback: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: OrchColors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center",
  },
  cardMeta: {
    flex: 1,
    gap: 3,
  },
  cardName: {
    fontFamily: OrchFonts.display,
    fontSize: 15,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  cardDesc: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    lineHeight: 18,
    color: OrchColors.textSecondary,
  },
  cardActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  connectedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  connectedText: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    fontWeight: "600",
    color: OrchColors.success,
  },
  connectBtn: {
    height: 36,
    minWidth: 104,
    borderRadius: OrchRadii.full,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  connectBtnPrimary: {
    backgroundColor: OrchColors.accent,
  },
  disconnectBtn: {
    backgroundColor: OrchColors.surfaceRaised,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
  },
  connectBtnText: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    fontWeight: "600",
  },
});
