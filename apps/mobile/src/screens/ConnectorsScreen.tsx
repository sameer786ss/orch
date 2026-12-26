import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import type { ComposioToolkitDto } from '@orch/api-client';
import { OrchButton, OrchFilterChip } from '../components/Actions';
import { OrchEmptyState, OrchNotice } from '../components/Feedback';
import { OrchCenteredLoader } from '../components/Progress';
import { useSessionStore } from '../data/sessionStore';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';

type ConnectorFilter = 'all' | 'connected';

function ToolkitLogo({
  logo,
  primaryColor,
  bgColor,
}: {
  logo?: string | null;
  primaryColor: string;
  bgColor: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [logo]);

  if (!logo || failed) {
    return (
      <View style={[styles.logoFallback, { backgroundColor: bgColor }]}>
        <Symbol glyph={Symbols.Extension} size={20} color={primaryColor} />
      </View>
    );
  }

  return (
    <Image
      source={{ uri: logo }}
      contentFit="contain"
      onError={() => setFailed(true)}
      style={[styles.logoImg, { backgroundColor: bgColor }]}
    />
  );
}

export function ConnectorsScreen() {
  const { colors } = useOrchTheme();

  const toolkits = useSessionStore((s) => s.toolkits);
  const toolkitsLoaded = useSessionStore((s) => s.toolkitsLoaded);
  const toolkitsLoading = useSessionStore((s) => s.toolkitsLoading);
  const toolkitsError = useSessionStore((s) => s.toolkitsError);
  const connectingToolkit = useSessionStore((s) => s.connectingToolkit);
  const disconnectingConnectionId = useSessionStore(
    (s) => s.disconnectingConnectionId,
  );
  const loadToolkits = useSessionStore((s) => s.loadToolkits);
  const connectToolkit = useSessionStore((s) => s.connectToolkit);
  const disconnectToolkit = useSessionStore((s) => s.disconnectToolkit);

  const [filter, setFilter] = useState<ConnectorFilter>('all');

  useFocusEffect(
    useCallback(() => {
      if (!toolkitsLoaded && !toolkitsLoading) {
        void loadToolkits();
      }
    }, [toolkitsLoaded, toolkitsLoading, loadToolkits]),
  );

  const filtered = useMemo(() => {
    const base =
      filter === 'connected' ? toolkits.filter((t) => t.connected) : toolkits;
    return [...base].sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [toolkits, filter]);

  const confirmDisconnect = useCallback(
    (item: ComposioToolkitDto) => {
      Alert.alert(
        'Disconnect app?',
        `Disconnect ${item.name} from your Orch account?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Disconnect',
            style: 'destructive',
            onPress: () => {
              if (item.connectionId) {
                void disconnectToolkit(item.connectionId);
              }
            },
          },
        ],
      );
    },
    [disconnectToolkit],
  );

  if (toolkitsLoading && toolkits.length === 0) {
    return <OrchCenteredLoader />;
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <FlashList
        data={filtered}
        keyExtractor={(item) => item.slug}
        refreshControl={
          <RefreshControl
            refreshing={toolkitsLoading && toolkits.length > 0}
            onRefresh={() => void loadToolkits()}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        ListHeaderComponent={
          <View>
            <View style={styles.filtersRow}>
              <OrchFilterChip
                label="All"
                selected={filter === 'all'}
                onPress={() => setFilter('all')}
              />
              <OrchFilterChip
                label="Connected"
                selected={filter === 'connected'}
                onPress={() => setFilter('connected')}
              />
            </View>
            {toolkitsError ? (
              <View style={styles.noticePad}>
                <OrchNotice
                  message={toolkitsError}
                  tone="error"
                  actionLabel="Retry"
                  onAction={() => void loadToolkits()}
                />
              </View>
            ) : null}
          </View>
        }
        renderItem={({ item }) => {
          const connecting = connectingToolkit === item.slug;
          const disconnecting =
            Boolean(item.connectionId) &&
            disconnectingConnectionId === item.connectionId;

          return (
            <View
              style={[
                styles.row,
                { borderBottomColor: colors.outlineVariant },
              ]}
            >
              <ToolkitLogo
                logo={item.logo}
                primaryColor={colors.primary}
                bgColor={colors.surfaceContainerHigh}
              />
              <View style={styles.rowText}>
                <Text
                  numberOfLines={1}
                  style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                >
                  {item.name}
                </Text>
                <Text
                  numberOfLines={2}
                  style={[
                    OrchTextStyles.bodySmall,
                    { color: colors.onSurfaceVariant },
                  ]}
                >
                  {item.description}
                </Text>
              </View>

              {item.connected ? (
                <OrchButton
                  label="Connected"
                  variant="tonal"
                  size="extra-small"
                  glyph={Symbols.Check}
                  loading={disconnecting}
                  disabled={disconnecting}
                  onPress={() => confirmDisconnect(item)}
                />
              ) : (
                <OrchButton
                  label="Connect"
                  variant="filled"
                  size="extra-small"
                  loading={connecting}
                  disabled={Boolean(connectingToolkit) && !connecting}
                  onPress={() => void connectToolkit(item.slug)}
                />
              )}
            </View>
          );
        }}
        ListEmptyComponent={
          <OrchEmptyState
            glyph={Symbols.Extension}
            title={
              filter === 'connected' ? 'No connected apps' : 'No apps available'
            }
            subtitle={
              filter === 'connected'
                ? 'Connect GitHub, Linear, Gmail, or Slack so Orch can act for you.'
                : 'Pull down to refresh the apps catalog.'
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
  filtersRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingTop: 4,
    paddingBottom: 10,
  },
  noticePad: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: OrchDimens.PageGutter,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  logoImg: {
    width: 38,
    height: 38,
    borderRadius: OrchShapes.small,
  },
  logoFallback: {
    width: 38,
    height: 38,
    borderRadius: OrchShapes.small,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  listContent: {
    paddingBottom: 24,
  },
});
