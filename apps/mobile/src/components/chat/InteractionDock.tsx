import type { ApprovalDecision, InteractionDto } from '@orch/api-client';
import { approvalOptionsForCommand } from '@orch/api-client/pure';
import { HelpCircle, Terminal } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { Button, Card, Input, Spinner, useThemeColor } from 'heroui-native';
import { Icon } from '@/components/Icon';
import { LAYOUT } from '@/lib/theme';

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
  const [answerText, setAnswerText] = useState('');
  const [pendingOption, setPendingOption] = useState<string | null>(null);
  const accentForeground = useThemeColor('accent-foreground');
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
      <View
        className="w-full self-center px-2.5 pb-1.5"
        style={{ maxWidth: LAYOUT.DOCK_MAX_WIDTH }}
      >
        <Card className="border-border border p-3.5">
          <Card.Body className="gap-2.5 p-0">
            <View className="flex-row items-center gap-2">
              <Icon as={Terminal} className="text-warning size-4.5" />
              <Text className="text-foreground flex-1 text-[15px] font-semibold">
                Approval required · {current.toolName}
              </Text>
              {interactions.length > 1 ? (
                <Text className="text-muted text-xs">
                  1 of {interactions.length}
                </Text>
              ) : null}
            </View>

            <View className="bg-surface-low gap-1 rounded-xl px-2.5 py-2">
              <Text
                selectable
                className="text-foreground font-mono text-[12.5px] leading-5"
              >
                {current.command}
              </Text>
              {current.cwd ? (
                <Text numberOfLines={1} className="text-muted text-xs">
                  {current.cwd}
                </Text>
              ) : null}
            </View>

            <View className="flex-row flex-wrap gap-2">
              {options.map((opt) => {
                const variant =
                  opt.decision === 'allow_once'
                    ? 'primary'
                    : opt.decision === 'deny'
                      ? 'outline'
                      : 'secondary';
                const isLoading = busy && respondingDecision === opt.decision;

                return (
                  <Button
                    key={opt.decision}
                    variant={variant}
                    size="sm"
                    isDisabled={busy}
                    onPress={() =>
                      void onRespond(current.id, { decision: opt.decision }).catch(() => {})
                    }
                  >
                    {isLoading ? (
                      <Spinner
                        size="sm"
                        color={variant === 'primary' ? accentForeground : 'default'}
                      />
                    ) : null}
                    <Button.Label>{opt.label}</Button.Label>
                  </Button>
                );
              })}
            </View>
          </Card.Body>
        </Card>
      </View>
    );
  }

  return (
    <View
      className="w-full self-center px-2.5 pb-1.5"
      style={{ maxWidth: LAYOUT.DOCK_MAX_WIDTH }}
    >
      <Card className="border-border border p-3.5">
        <Card.Body className="gap-2.5 p-0">
          <View className="flex-row items-center gap-2">
            <Icon as={HelpCircle} className="text-accent size-4.5" />
            <Text className="text-foreground flex-1 text-[15px] font-semibold">
              {current.question}
            </Text>
            {interactions.length > 1 ? (
              <Text className="text-muted text-xs">
                1 of {interactions.length}
              </Text>
            ) : null}
          </View>

          {current.options.length > 0 ? (
            <View className="flex-row flex-wrap gap-2">
              {current.options.map((opt) => {
                const isLoading = busy && pendingOption === opt;
                return (
                  <Button
                    key={opt}
                    variant="secondary"
                    size="sm"
                    isDisabled={busy}
                    onPress={() => void submitAnswer(opt, opt)}
                  >
                    {isLoading ? <Spinner size="sm" /> : null}
                    <Button.Label>{opt}</Button.Label>
                  </Button>
                );
              })}
            </View>
          ) : null}

          {current.allowFreeText ? (
            <View className="flex-row items-center gap-2">
              <Input
                value={answerText}
                onChangeText={setAnswerText}
                placeholder="Type an answer…"
                autoCapitalize="sentences"
                autoCorrect
                editable={!busy}
                returnKeyType="send"
                onSubmitEditing={() => void submitAnswer(answerText)}
                containerClassName="flex-1"
                className="h-11"
              />
              <Button
                variant="primary"
                size="md"
                isDisabled={busy || !answerText.trim()}
                onPress={() => void submitAnswer(answerText)}
              >
                {busy && !pendingOption ? (
                  <Spinner size="sm" color={accentForeground} />
                ) : null}
                <Button.Label>Reply</Button.Label>
              </Button>
            </View>
          ) : null}
        </Card.Body>
      </Card>
    </View>
  );
});
