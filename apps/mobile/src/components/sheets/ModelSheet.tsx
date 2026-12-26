import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import type { ThinkingLevel } from '@orch/api-client';
import { formatTokens } from '@orch/api-client/pure';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchSegmentedControl } from '../Actions';
import { OrchSheetHeader } from '../ScreenLayout';
import { useChatStore } from '../../data/chatStore';
import { useActiveChatModel } from '../../data/selectors';
import { useSessionStore } from '../../data/sessionStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function ModelSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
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

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.surfaceContainerLow }]}
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <OrchSheetHeader
        title="Model & reasoning"
        subtitle="Applies to this run and becomes your default"
      />
      <View style={styles.body}>
        {supportedLevels.length > 1 ? (
          <View style={styles.effortSection}>
            <Text
              style={[
                OrchTextStyles.labelMedium,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Thinking effort
            </Text>
            <OrchSegmentedControl<ThinkingLevel>
              value={
                supportedLevels.includes(selectedThinking)
                  ? selectedThinking
                  : supportedLevels[0]!
              }
              onChange={(next) => applySelection(selectedModelId, next)}
              options={supportedLevels.map((lvl) => ({
                value: lvl,
                label: lvl.charAt(0).toUpperCase() + lvl.slice(1),
              }))}
            />
          </View>
        ) : null}

        <View style={styles.list}>
          {models.map((m) => {
            const selected = m.id === selectedModelId;
            return (
              <Pressable
                key={m.id}
                onPress={() => {
                  applySelection(m.id, selectedThinking);
                  navigation.goBack();
                }}
                android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
                style={[
                  styles.modelCard,
                  {
                    backgroundColor: selected
                      ? colors.surfaceContainerHighest
                      : colors.surfaceContainerHigh,
                    borderColor: selected ? colors.primary : 'transparent',
                  },
                ]}
              >
                <View style={styles.modelRow}>
                  <View style={styles.modelInfo}>
                    <Text
                      style={[
                        OrchTextStyles.titleSmall,
                        { color: colors.onSurface },
                      ]}
                    >
                      {m.name}
                    </Text>
                    <Text
                      style={[
                        OrchTextStyles.bodySmall,
                        { color: colors.onSurfaceVariant },
                      ]}
                    >
                      {m.provider} · {formatTokens(m.contextWindow)} context
                      {m.modalities.image ? ' · Vision' : ''}
                    </Text>
                  </View>
                  {selected ? (
                    <Symbol
                      glyph={Symbols.CheckCircle}
                      size={20}
                      color={colors.primary}
                      filled
                    />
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

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  body: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 16,
  },
  effortSection: {
    gap: 8,
  },
  list: {
    gap: 8,
  },
  modelCard: {
    borderRadius: OrchShapes.large,
    borderWidth: 1,
    overflow: 'hidden',
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  modelInfo: {
    flex: 1,
    gap: 2,
  },
});
