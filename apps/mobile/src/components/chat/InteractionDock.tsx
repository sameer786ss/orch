import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ApprovalDecision, InteractionDto } from '@orch/api-client';
import { approvalOptionsForCommand } from '@orch/api-client/pure';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';
import { OrchActionChip, OrchButton } from '../Actions';
import { OrchField } from '../Fields';

export const InteractionDock = React.memo(function InteractionDock({
  interactions,
  workspaceLabel,
  respondingId,
  respondingDecision,
  onRespond,
}: {
  interactions: InteractionDto[];
  workspaceLabel: string;
  respondingId: string | null;
  respondingDecision: ApprovalDecision | null;
  onRespond: (
    interactionId: string,
    payload: { decision?: ApprovalDecision; answer?: string },
  ) => Promise<void>;
}) {
  const { colors } = useOrchTheme();
  const [answerText, setAnswerText] = useState('');
  const [pendingOption, setPendingOption] = useState<string | null>(null);
  const current = interactions[0];

  useEffect(() => {
    setAnswerText('');
    setPendingOption(null);
  }, [current?.id]);

  if (!current) return null;
  const busy = respondingId === current.id;

  const submitAnswer = async (text: string, optionKey?: string) => {
    const clean = text.trim();
    if (!clean || busy) return;
    if (optionKey) setPendingOption(optionKey);
    try {
      await onRespond(current.id, { answer: clean });
      setAnswerText('');
    } catch {
      // Keep draft answer intact so user can retry on network error
    } finally {
      setPendingOption(null);
    }
  };

  if (current.kind === 'approval') {
    const options = approvalOptionsForCommand(workspaceLabel);
    return (
      <View style={styles.outer}>
        <View
          style={[
            styles.card,
            {
              backgroundColor: colors.surfaceContainerHigh,
              borderColor: colors.outline,
            },
          ]}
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
                loading={busy && respondingDecision === opt.decision}
                disabled={busy}
                onPress={() =>
                  void onRespond(current.id, { decision: opt.decision }).catch(() => {})
                }
              />
            ))}
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.outer}>
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.surfaceContainerHigh,
            borderColor: colors.outline,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <Symbol glyph={Symbols.Help} size={18} color={colors.primary} />
          <Text style={[OrchTextStyles.titleSmall, { color: colors.onSurface, flex: 1 }]}>
            {current.question}
          </Text>
          {interactions.length > 1 ? (
            <Text style={[OrchTextStyles.labelSmall, { color: colors.onSurfaceVariant }]}>
              1 of {interactions.length}
            </Text>
          ) : null}
        </View>

        {current.options.length > 0 ? (
          <View style={styles.optionsWrap}>
            {current.options.map((opt) => (
              <OrchActionChip
                key={opt}
                label={opt}
                loading={busy && pendingOption === opt}
                disabled={busy}
                onPress={() => void submitAnswer(opt, opt)}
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
              size="medium"
              loading={busy && !pendingOption}
              disabled={busy || !answerText.trim()}
              onPress={() => void submitAnswer(answerText)}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
});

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
