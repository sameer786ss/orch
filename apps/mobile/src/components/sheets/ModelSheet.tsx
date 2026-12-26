import type { ThinkingLevel } from '@orch/api-client';
import { formatTokens } from '@orch/api-client/pure';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CheckCircle2 } from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '@/components/ui/icon';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { useActiveChatModel } from '@/data/selectors';
import { useSessionStore } from '@/data/sessionStore';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';
import { SheetHeader } from '../SheetHeader';

export function ModelSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();

  const models = useSessionStore((s) => s.models);
  const setThreadModelAndThinking = useChatStore(
    (s) => s.setThreadModelAndThinking,
  );
  const { modelId: currentModelId, thinkingLevel: currentThinking } =
    useActiveChatModel();

  const [selectedModelId, setSelectedModelId] = useState(currentModelId);
  const [selectedThinking, setSelectedThinking] =
    useState<ThinkingLevel>(currentThinking);

  const chosenModel = useMemo(
    () =>
      models.find((m) => m.id === selectedModelId) ??
      models.find((m) => m.id === currentModelId) ??
      models[0] ??
      null,
    [models, selectedModelId, currentModelId],
  );

  const supportedLevels = chosenModel?.thinkingLevels ?? ['low', 'medium', 'high'];

  const applySelection = (modelId: string, level: ThinkingLevel) => {
    const model = models.find((m) => m.id === modelId);
    const levels = model?.thinkingLevels ?? ['medium'];
    const clampedLevel = levels.includes(level) ? level : (levels[0] ?? 'medium');
    setSelectedModelId(modelId);
    setSelectedThinking(clampedLevel);
    void setThreadModelAndThinking(modelId, clampedLevel);
  };

  const activeThinkingValue = supportedLevels.includes(selectedThinking)
    ? selectedThinking
    : supportedLevels[0]!;

  return (
    <ScrollView
      className="bg-popover flex-1"
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <SheetHeader
        title="Model & reasoning"
        subtitle="Applies to this run and becomes your default"
      />
      <View className="gap-4 px-5">
        {supportedLevels.length > 1 ? (
          <View className="gap-2">
            <Text className="text-muted-foreground text-xs font-medium">
              Thinking effort
            </Text>
            <Tabs
              value={activeThinkingValue}
              onValueChange={(next) =>
                applySelection(selectedModelId, next as ThinkingLevel)
              }
            >
              <TabsList className="bg-surface-high border-border h-11 w-full rounded-full border p-1">
                {supportedLevels.map((lvl) => {
                  const active = activeThinkingValue === lvl;
                  return (
                    <TabsTrigger
                      key={lvl}
                      value={lvl}
                      className={cn(
                        'flex-1 rounded-full py-1.5',
                        active && 'bg-primary-container border-transparent'
                      )}
                    >
                      <Text
                        className={cn(
                          'text-xs font-medium',
                          active ? 'text-foreground' : 'text-muted-foreground'
                        )}
                      >
                        {lvl.charAt(0).toUpperCase() + lvl.slice(1)}
                      </Text>
                    </TabsTrigger>
                  );
                })}
              </TabsList>
            </Tabs>
          </View>
        ) : null}

        <View className="gap-2">
          {models.map((m) => {
            const selected = m.id === selectedModelId;
            return (
              <Pressable
                key={m.id}
                onPress={() => {
                  applySelection(m.id, selectedThinking);
                  navigation.goBack();
                }}
                className={cn(
                  'overflow-hidden rounded-2xl border px-3.5 py-3 active:opacity-85',
                  selected
                    ? 'border-primary bg-surface-highest'
                    : 'bg-surface-high border-transparent'
                )}
              >
                <View className="flex-row items-center gap-3">
                  <View className="flex-1 gap-0.5">
                    <Text className="text-foreground text-[15px] font-semibold">
                      {m.name}
                    </Text>
                    <Text className="text-muted-foreground text-xs">
                      {m.provider} · {formatTokens(m.contextWindow)} context
                      {m.modalities.image ? ' · Vision' : ''}
                    </Text>
                  </View>
                  {selected ? (
                    <Icon as={CheckCircle2} className="text-primary size-5" />
                  ) : null}
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}
