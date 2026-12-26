import type { ApprovalDecision, InteractionDto } from '@orch/api-client';
import { approvalOptionsForCommand } from '@orch/api-client/pure';
import { HelpCircle, Terminal } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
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
        <Card variant="outline" padding="compact">
          <View className="flex-row items-center gap-2">
            <Icon as={Terminal} className="text-warning size-4.5" />
            <Text className="text-foreground flex-1 text-[15px] font-semibold">
              Approval required · {current.toolName}
            </Text>
            {interactions.length > 1 ? (
              <Text className="text-muted-foreground text-xs">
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
              <Text numberOfLines={1} className="text-muted-foreground text-xs">
                {current.cwd}
              </Text>
            ) : null}
          </View>

          <View className="flex-row flex-wrap gap-2">
            {options.map((opt) => {
              const variant =
                opt.decision === 'allow_once'
                  ? 'default'
                  : opt.decision === 'deny'
                    ? 'outline'
                    : 'secondary';
              const isLoading = busy && respondingDecision === opt.decision;

              return (
                <Button
                  key={opt.decision}
                  variant={variant}
                  size="xs"
                  disabled={busy}
                  onPress={() =>
                    void onRespond(current.id, { decision: opt.decision }).catch(() => {})
                  }
                >
                  {isLoading ? (
                    <ActivityIndicator
                      size={14}
                      colorClassName={
                        variant === 'default'
                          ? 'text-primary-foreground'
                          : 'text-foreground'
                      }
                    />
                  ) : null}
                  <Text>{opt.label}</Text>
                </Button>
              );
            })}
          </View>
        </Card>
      </View>
    );
  }

  return (
    <View
      className="w-full self-center px-2.5 pb-1.5"
      style={{ maxWidth: LAYOUT.DOCK_MAX_WIDTH }}
    >
      <Card variant="outline" padding="compact">
        <View className="flex-row items-center gap-2">
          <Icon as={HelpCircle} className="text-primary size-4.5" />
          <Text className="text-foreground flex-1 text-[15px] font-semibold">
            {current.question}
          </Text>
          {interactions.length > 1 ? (
            <Text className="text-muted-foreground text-xs">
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
                  size="xs"
                  disabled={busy}
                  onPress={() => void submitAnswer(opt, opt)}
                >
                  {isLoading ? (
                    <ActivityIndicator size={13} colorClassName="text-foreground" />
                  ) : null}
                  <Text>{opt}</Text>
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
              className="bg-surface-low flex-1"
            />
            <Button
              size="default"
              className="h-11 px-5"
              disabled={busy || !answerText.trim()}
              onPress={() => void submitAnswer(answerText)}
            >
              {busy && !pendingOption ? (
                <ActivityIndicator size={16} colorClassName="text-primary-foreground" />
              ) : null}
              <Text>Reply</Text>
            </Button>
          </View>
        ) : null}
      </Card>
    </View>
  );
});
