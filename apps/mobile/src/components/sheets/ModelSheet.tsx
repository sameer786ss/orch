import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import type { ThinkingLevel } from '@orch/api-client';
import { formatTokens } from '@orch/api-client/pure';
import { OrchSegmentedControl } from '../Actions';
import { OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useChatStore } from '../../data/chatStore';
import { useSessionStore } from '../../data/sessionStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function ModelSheet({
  visible,
  onDismiss,
}: {
  visible: boolean;
  onDismiss: () => void;
}) {
  const { colors } = useOrchTheme();
  const models = useSessionStore((s) => s.models);
  const threads = useSessionStore((s) => s.threads);
  const defaultModelId = useSessionStore((s) => s.defaultModelId);
  const thinkingEffort = useSessionStore((s) => s.thinkingEffort);

  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const draftModelId = useChatStore((s) => s.draftModelId);
  const draftThinkingLevel = useChatStore((s) => s.draftThinkingLevel);
  const setThreadModelAndThinking = useChatStore(
    (s) => s.setThreadModelAndThinking,
  );

  const activeThread = activeThreadId
    ? threads.find((t) => t.id === activeThreadId) ?? null
    : null;
  const currentModelId = activeThread?.modelId ?? draftModelId ?? defaultModelId;
  const currentThinking: ThinkingLevel =
    activeThread?.thinkingLevel ?? draftThinkingLevel ?? thinkingEffort;

  const [selectedModelId, setSelectedModelId] = useState(currentModelId);
  const [selectedThinking, setSelectedThinking] =
    useState<ThinkingLevel>(currentThinking);

  useEffect(() => {
    if (visible) {
      setSelectedModelId(currentModelId);
      setSelectedThinking(currentThinking);
    }
  }, [visible, currentModelId, currentThinking]);

  const effectiveModelId = visible ? selectedModelId : currentModelId;
  const chosenModel = useMemo(
    () =>
      models.find((m) => m.id === effectiveModelId) ??
      models.find((m) => m.id === currentModelId) ??
      models[0] ??
      null,
    [models, effectiveModelId, currentModelId],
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
    <OrchSheet visible={visible} onDismiss={onDismiss} scrollable>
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
              onChange={(next) => applySelection(effectiveModelId, next)}
              options={supportedLevels.map((lvl) => ({
                value: lvl,
                label: lvl.charAt(0).toUpperCase() + lvl.slice(1),
              }))}
            />
          </View>
        ) : null}

        <View style={styles.list}>
          {models.map((m) => {
            const selected = m.id === effectiveModelId;
            return (
              <Surface
                key={m.id}
                elevation={0}
                backgroundColor={
                  selected
                    ? colors.surfaceContainerHighest
                    : colors.surfaceContainerHigh
                }
                borderRadius={OrchShapes.large}
                style={[
                  styles.modelCard,
                  { borderColor: selected ? colors.primary : 'transparent' },
                ]}
              >
                <Pressable
                  onPress={() => {
                    applySelection(m.id, selectedThinking);
                    onDismiss();
                  }}
                  style={styles.modelRow}
                >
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
                </Pressable>
              </Surface>
            );
          })}
        </View>
      </View>
    </OrchSheet>
  );
}

const styles = StyleSheet.create({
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
