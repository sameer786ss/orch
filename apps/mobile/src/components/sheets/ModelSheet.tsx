import type { ThinkingLevel } from '@orch/api-client';
import { formatTokens } from '@orch/api-client/pure';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CheckCircle2 } from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PressableFeedback, Tabs } from 'heroui-native';
import { Icon } from '@/components/Icon';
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
      className="bg-overlay flex-1"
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
            <Text className="text-muted text-xs font-medium">
              Thinking effort
            </Text>
            <Tabs
              variant="primary"
              value={activeThinkingValue}
              onValueChange={(next) =>
                applySelection(selectedModelId, next as ThinkingLevel)
              }
            >
              <Tabs.List className="w-full">
                <Tabs.Indicator />
                {supportedLevels.map((lvl) => (
                  <Tabs.Trigger key={lvl} value={lvl} className="flex-1">
                    <Tabs.Label>
                      {lvl.charAt(0).toUpperCase() + lvl.slice(1)}
                    </Tabs.Label>
                  </Tabs.Trigger>
                ))}
              </Tabs.List>
            </Tabs>
          </View>
        ) : null}

        <View className="gap-2">
          {models.map((m) => {
            const selected = m.id === selectedModelId;
            return (
              <PressableFeedback
                key={m.id}
                onPress={() => {
                  applySelection(m.id, selectedThinking);
                  navigation.goBack();
                }}
                className={cn(
                  'overflow-hidden rounded-2xl border px-3.5 py-3',
                  selected
                    ? 'border-accent bg-surface-tertiary'
                    : 'bg-surface-secondary border-transparent',
                )}
              >
                <View className="flex-row items-center gap-3">
                  <View className="flex-1 gap-0.5">
                    <Text className="text-foreground text-[15px] font-semibold">
                      {m.name}
                    </Text>
                    <Text className="text-muted text-xs">
                      {m.provider} · {formatTokens(m.contextWindow)} context
                      {m.modalities.image ? ' · Vision' : ''}
                    </Text>
                  </View>
                  {selected ? (
                    <Icon as={CheckCircle2} className="text-accent size-5" />
                  ) : null}
                </View>
              </PressableFeedback>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}
