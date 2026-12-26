import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import type { ComposioToolkitDto } from '@orch/api-client';
import { OrchButton, OrchFilterChip } from '../components/Actions';
import { OrchEmptyState, OrchNotice } from '../components/Feedback';
import { LargeTitle } from '../components/HomeChrome';
import { OrchTile } from '../components/Identity';
import { OrchCenteredLoader } from '../components/Progress';
import { useChatStore } from '../data/chatStore';
import { useSessionStore } from '../data/sessionStore';
import { Symbol, Symbols } from '../icons/Symbols';
import type { RootStackParamList } from '../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { stackPosition, stackShape } from '../utils/stackShapes';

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
      <OrchTile glyph={Symbols.Extension} color={primaryColor} size={40} />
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
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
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
  const startNewChat = useChatStore((s) => s.startNewChat);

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

  const handleStartNewRun = useCallback(() => {
    startNewChat();
    navigation.navigate('Chat');
  }, [navigation, startNewChat]);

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
            <LargeTitle title="Apps" />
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
        renderItem={({ item, index }) => {
          const pos = stackPosition(index, filtered.length);
          const radii = stackShape(pos);
          const connecting = connectingToolkit === item.slug;
          const disconnecting =
            Boolean(item.connectionId) &&
            disconnectingConnectionId === item.connectionId;

          return (
            <View style={styles.itemWrap}>
              <View
                style={[
                  styles.card,
                  radii,
                  { backgroundColor: colors.surfaceContainer },
                ]}
              >
                <ToolkitLogo
                  logo={item.logo}
                  primaryColor={colors.primary}
                  bgColor={colors.surfaceContainerHigh}
                />
                <View style={styles.cardText}>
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

      <View
        style={[
          styles.fabWrap,
          { backgroundColor: colors.primaryContainer },
        ]}
      >
        <Pressable
          onPress={handleStartNewRun}
          android_ripple={{ color: `${colors.onPrimaryContainer}24`, foreground: true }}
          accessibilityRole="button"
          accessibilityLabel="New run"
          style={({ pressed }) => [styles.fab, pressed && styles.fabPressed]}
        >
          <Symbol glyph={Symbols.Add} size={22} color={colors.onPrimaryContainer} />
          <Text
            style={[
              OrchTextStyles.labelLarge,
              { color: colors.onPrimaryContainer },
            ]}
          >
            New run
          </Text>
        </Pressable>
      </View>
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
    paddingBottom: 10,
  },
  noticePad: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 8,
  },
  itemWrap: {
    paddingHorizontal: OrchDimens.PageGutter,
    marginBottom: 4,
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 14,
  },
  logoImg: {
    width: 40,
    height: 40,
    borderRadius: OrchShapes.medium,
  },
  cardText: {
    flex: 1,
    gap: 2,
  },
  listContent: {
    paddingBottom: OrchDimens.ListBottom,
  },
  fabWrap: {
    position: 'absolute',
    right: 20,
    bottom: 16,
    borderRadius: OrchShapes.large,
    elevation: 4,
    overflow: 'hidden',
  },
  fab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 52,
    paddingHorizontal: 18,
  },
  fabPressed: {
    opacity: 0.88,
  },
});
