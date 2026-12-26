import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import type { ApprovalDecision, InteractionDto } from '@orch/api-client';
import { approvalOptionsForCommand } from '@orch/api-client/pure';
import { OrchActionChip, OrchButton } from '../Actions';
import { OrchField } from '../Fields';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';

export function InteractionDock({
  interactions,
  workspaceLabel,
  respondingId,
  onRespond,
}: {
  interactions: InteractionDto[];
  workspaceLabel: string;
  respondingId: string | null;
  onRespond: (
    interactionId: string,
    payload: { decision?: ApprovalDecision; answer?: string },
  ) => Promise<void>;
}) {
  const { colors } = useOrchTheme();
  const [answerText, setAnswerText] = useState('');
  const current = interactions[0];

  useEffect(() => {
    setAnswerText('');
  }, [current?.id]);

  if (!current) return null;
  const busy = respondingId === current.id;

  const submitAnswer = async (text: string) => {
    const clean = text.trim();
    if (!clean || busy) return;
    try {
      await onRespond(current.id, { answer: clean });
      setAnswerText('');
    } catch {
      // Keep draft answer intact so user can retry on network error
    }
  };

  if (current.kind === 'approval') {
    const options = approvalOptionsForCommand(workspaceLabel);
    return (
      <View style={styles.outer}>
        <Surface
          elevation={0}
          backgroundColor={colors.surfaceContainerHigh}
          borderRadius={OrchShapes.extraLarge}
          style={[styles.card, { borderColor: colors.outline }]}
        >
          <View style={styles.headerRow}>
            <Symbol glyph={Symbols.Terminal} size={18} color={colors.secondary} />
            <Text style={[OrchTextStyles.titleSmall, { color: colors.onSurface, flex: 1 }]}>
              Approval required · {current.toolName}
            </Text>
            {interactions.length > 1 ? (
              <Text style={[OrchTextStyles.labelSmall, { color: colors.onSurfaceVariant }]}>
                1 of {interactions.length}
              </Text>
            ) : null}
          </View>

          <View
            style={[
              styles.commandBox,
              { backgroundColor: colors.surfaceContainerLow },
            ]}
          >
            <Text selectable style={[CodeTextStyle, { color: colors.onSurface }]}>
              {current.command}
            </Text>
            {current.cwd ? (
              <Text
                numberOfLines={1}
                style={[OrchTextStyles.labelSmall, { color: colors.onSurfaceVariant }]}
              >
                {current.cwd}
              </Text>
            ) : null}
          </View>

          <View style={styles.actionsWrap}>
            {options.map((opt) => (
              <OrchButton
                key={opt.decision}
                label={opt.label}
                size="extra-small"
                variant={
                  opt.decision === 'allow_once'
                    ? 'filled'
                    : opt.decision === 'deny'
                      ? 'outlined'
                      : 'tonal'
                }
                loading={busy}
                disabled={busy}
                onPress={() => void onRespond(current.id, { decision: opt.decision }).catch(() => {})}
              />
            ))}
          </View>
        </Surface>
      </View>
    );
  }

  return (
    <View style={styles.outer}>
      <Surface
        elevation={0}
        backgroundColor={colors.surfaceContainerHigh}
        borderRadius={OrchShapes.extraLarge}
        style={[styles.card, { borderColor: colors.outline }]}
      >
        <View style={styles.headerRow}>
          <Symbol glyph={Symbols.Help} size={18} color={colors.primary} />
          <Text style={[OrchTextStyles.titleSmall, { color: colors.onSurface, flex: 1 }]}>
            {current.question}
          </Text>
        </View>

        {current.options.length > 0 ? (
          <View style={styles.optionsWrap}>
            {current.options.map((opt) => (
              <OrchActionChip
                key={opt}
                label={opt}
                disabled={busy}
                onPress={() => void submitAnswer(opt)}
              />
            ))}
          </View>
        ) : null}

        {current.allowFreeText ? (
          <View style={styles.replyRow}>
            <View style={styles.replyField}>
              <OrchField
                value={answerText}
                onChangeText={setAnswerText}
                placeholder="Type an answer…"
                autoCapitalize="sentences"
                autoCorrect
                disabled={busy}
                returnKeyType="send"
                onSubmitEditing={() => void submitAnswer(answerText)}
              />
            </View>
            <OrchButton
              label="Reply"
              size="small"
              loading={busy}
              disabled={busy || !answerText.trim()}
              onPress={() => void submitAnswer(answerText)}
            />
          </View>
        ) : null}
      </Surface>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    paddingHorizontal: OrchDimens.DockGutter,
    paddingBottom: 6,
    maxWidth: OrchDimens.DockMaxWidth,
    width: '100%',
    alignSelf: 'center',
  },
  card: {
    borderRadius: OrchShapes.extraLarge,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  commandBox: {
    borderRadius: OrchShapes.small,
    paddingHorizontal: 10,
    paddingVertical: 8,
    gap: 4,
  },
  actionsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  optionsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  replyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  replyField: {
    flex: 1,
  },
});
