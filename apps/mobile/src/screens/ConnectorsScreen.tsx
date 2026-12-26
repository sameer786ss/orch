import type { ComposioToolkitDto } from '@orch/api-client';
import { useFocusEffect } from '@react-navigation/native';
import { FlashList } from '@shopify/flash-list';
import { Check, Puzzle } from 'lucide-react-native';
import React, { useCallback, useMemo, useState } from 'react';
import { RefreshControl, Text, View } from 'react-native';
import {
  Button,
  Chip,
  Spinner,
  useThemeColor,
} from 'heroui-native';
import { showConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { Icon } from '@/components/Icon';
import { Image } from '@/components/Image';
import { NoticeBanner } from '@/components/NoticeBanner';
import { CenteredLoader } from '@/components/StatusIndicators';
import { useSessionStore } from '@/data/sessionStore';

type ConnectorFilter = 'all' | 'connected';

function ToolkitLogo({ logo }: { logo?: string | null }) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const failed = !logo || failedLogo === logo;

  if (failed) {
    return (
      <View className="bg-surface-secondary size-9.5 items-center justify-center rounded-xl">
        <Icon as={Puzzle} className="text-accent size-5" />
      </View>
    );
  }

  return (
    <Image
      source={{ uri: logo }}
      contentFit="contain"
      onError={() => setFailedLogo(logo)}
      className="bg-surface-secondary size-9.5 rounded-xl"
    />
  );
}

export function ConnectorsScreen() {
  const accentForeground = useThemeColor('accent-foreground');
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
      showConfirmDialog({
        title: 'Disconnect app?',
        description: `Disconnect ${item.name} from your Orch account?`,
        confirmLabel: 'Disconnect',
        destructive: true,
        onConfirm: () => {
          if (item.connectionId) {
            void disconnectToolkit(item.connectionId);
          }
        },
      });
    },
    [disconnectToolkit],
  );

  if (toolkitsLoading && toolkits.length === 0) {
    return <CenteredLoader />;
  }

  return (
    <View className="bg-background flex-1">
      <FlashList
        data={filtered}
        keyExtractor={(item) => item.slug}
        refreshControl={
          <RefreshControl
            refreshing={toolkitsLoading && toolkits.length > 0}
            onRefresh={() => void loadToolkits()}
            tintColorClassName="text-accent"
            colorsClassName="text-accent"
          />
        }
        ListHeaderComponent={
          <View>
            <View className="flex-row gap-2 px-5 pt-1 pb-2.5">
              {(
                [
                  { value: 'all', label: 'All' },
                  { value: 'connected', label: 'Connected' },
                ] as const
              ).map((opt) => {
                const selected = filter === opt.value;
                return (
                  <Chip
                    key={opt.value}
                    size="lg"
                    variant={selected ? 'primary' : 'secondary'}
                    color="default"
                    onPress={() => setFilter(opt.value)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                  >
                    <Chip.Label>{opt.label}</Chip.Label>
                  </Chip>
                );
              })}
            </View>
            {toolkitsError ? (
              <View className="px-5 pb-2">
                <NoticeBanner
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
            <View className="border-border flex-row items-center gap-3 border-b px-5 py-3.5">
              <ToolkitLogo logo={item.logo} />
              <View className="flex-1 gap-0.5">
                <Text numberOfLines={1} className="text-foreground text-[15px] font-semibold">
                  {item.name}
                </Text>
                <Text numberOfLines={2} className="text-muted text-xs">
                  {item.description}
                </Text>
              </View>

              {item.connected ? (
                <Button
                  variant="secondary"
                  size="sm"
                  isDisabled={disconnecting}
                  onPress={() => confirmDisconnect(item)}
                >
                  {disconnecting ? (
                    <Spinner size="sm" />
                  ) : (
                    <Icon as={Check} className="text-foreground size-3.5" />
                  )}
                  <Button.Label>Connected</Button.Label>
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="sm"
                  isDisabled={Boolean(connectingToolkit) && !connecting}
                  onPress={() => void connectToolkit(item.slug)}
                >
                  {connecting ? (
                    <Spinner size="sm" color={accentForeground} />
                  ) : null}
                  <Button.Label>Connect</Button.Label>
                </Button>
              )}
            </View>
          );
        }}
        ListEmptyComponent={
          <EmptyState
            icon={Puzzle}
            title={filter === 'connected' ? 'No connected apps' : 'No apps available'}
            subtitle={
              filter === 'connected'
                ? 'Connect GitHub, Linear, Gmail, or Slack so Orch can act for you.'
                : 'Pull down to refresh the apps catalog.'
            }
          />
        }
        contentContainerStyle={{ paddingBottom: 24 }}
      />
    </View>
  );
}
