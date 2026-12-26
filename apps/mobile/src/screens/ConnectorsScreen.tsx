import type { ComposioToolkitDto } from '@orch/api-client';
import { useFocusEffect } from '@react-navigation/native';
import { FlashList } from '@shopify/flash-list';
import { Image } from 'expo-image';
import { Check, Puzzle } from 'lucide-react-native';
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, View } from 'react-native';
import { showConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState } from '@/components/EmptyState';
import { NoticeBanner } from '@/components/NoticeBanner';
import { CenteredLoader } from '@/components/StatusIndicators';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useSessionStore } from '@/data/sessionStore';
import { cn } from '@/lib/utils';

type ConnectorFilter = 'all' | 'connected';

function ToolkitLogo({ logo }: { logo?: string | null }) {
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const failed = !logo || failedLogo === logo;

  if (failed) {
    return (
      <View className="bg-surface-high size-9.5 items-center justify-center rounded-xl">
        <Icon as={Puzzle} className="text-primary size-5" />
      </View>
    );
  }

  return (
    <Image
      source={{ uri: logo }}
      contentFit="contain"
      onError={() => setFailedLogo(logo)}
      className="bg-surface-high size-9.5 rounded-xl"
      style={{ width: 38, height: 38, borderRadius: 10 }}
    />
  );
}

export function ConnectorsScreen() {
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
            tintColorClassName="text-primary"
            colorsClassName="text-primary"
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
                  <Pressable
                    key={opt.value}
                    onPress={() => setFilter(opt.value)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    className={cn(
                      'min-h-9 items-center justify-center rounded-full border px-3.5 py-1.5 active:opacity-80',
                      selected
                        ? 'bg-surface-highest border-transparent'
                        : 'border-input bg-transparent'
                    )}
                  >
                    <Text
                      className={cn(
                        'text-xs font-medium',
                        selected ? 'text-foreground' : 'text-muted-foreground'
                      )}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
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
                <Text numberOfLines={2} className="text-muted-foreground text-xs">
                  {item.description}
                </Text>
              </View>

              {item.connected ? (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={disconnecting}
                  onPress={() => confirmDisconnect(item)}
                >
                  {disconnecting ? (
                    <ActivityIndicator size={13} colorClassName="text-secondary-foreground" />
                  ) : (
                    <Icon as={Check} className="text-secondary-foreground size-3.5" />
                  )}
                  <Text>Connected</Text>
                </Button>
              ) : (
                <Button
                  size="xs"
                  disabled={Boolean(connectingToolkit) && !connecting}
                  onPress={() => void connectToolkit(item.slug)}
                >
                  {connecting ? (
                    <ActivityIndicator size={13} colorClassName="text-primary-foreground" />
                  ) : null}
                  <Text>Connect</Text>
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
