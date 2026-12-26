import type { ThreadStatusDto } from '@orch/api-client';
import { AlertCircle, CheckCircle2, Circle } from 'lucide-react-native';
import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { Accordion, Spinner, useThemeColor } from 'heroui-native';
import { Icon } from '@/components/Icon';
import { LAYOUT } from '@/lib/theme';
import { cn } from '@/lib/utils';

export const StatusDock = React.memo(function StatusDock({
  status,
}: {
  status: ThreadStatusDto | null;
}) {
  const [expanded, setExpanded] = useState(false);
  const accentColor = useThemeColor('accent');

  if (!status || status.steps.length === 0) return null;
  const doneCount = status.steps.filter((s) => s.status === 'completed').length;
  const totalCount = status.steps.length;
  const currentStep =
    status.steps.find((s) => s.status === 'in_progress') ??
    status.steps.find((s) => s.status === 'pending');

  return (
    <View
      className="w-full self-center px-2.5 pb-1.5"
      style={{ maxWidth: LAYOUT.DOCK_MAX_WIDTH }}
    >
      <Accordion
        variant="surface"
        selectionMode="single"
        hideSeparator
        value={expanded ? 'status' : undefined}
        onValueChange={(next: string | undefined) => setExpanded(next === 'status')}
        className="border-border rounded-2xl border"
      >
        <Accordion.Item value="status">
          <Accordion.Trigger className="px-3.5 py-2.5">
            <View className="flex-1 flex-row items-center gap-2">
              {currentStep?.status === 'in_progress' ? (
                <Spinner size="sm" color={accentColor} />
              ) : (
                <Icon
                  as={CheckCircle2}
                  className={cn(
                    'size-4',
                    doneCount === totalCount ? 'text-success' : 'text-muted',
                  )}
                />
              )}
              <Text
                numberOfLines={1}
                className="text-foreground flex-1 text-xs font-medium"
              >
                {status.title || currentStep?.title || 'Task progress'}
              </Text>
              <Text className="text-muted text-xs">
                {doneCount}/{totalCount}
              </Text>
            </View>
            <Accordion.Indicator />
          </Accordion.Trigger>

          <Accordion.Content className="gap-1.5 px-3.5 pb-2.5 pt-0">
            {status.steps.map((step) => {
              const StepIcon =
                step.status === 'completed'
                  ? CheckCircle2
                  : step.status === 'failed'
                    ? AlertCircle
                    : Circle;
              const iconColorClass =
                step.status === 'completed'
                  ? 'text-success'
                  : step.status === 'failed'
                    ? 'text-danger'
                    : step.status === 'in_progress'
                      ? 'text-accent'
                      : 'text-muted';

              return (
                <View key={step.id} className="flex-row items-center gap-2">
                  {step.status === 'in_progress' ? (
                    <Spinner size="sm" color={accentColor} />
                  ) : (
                    <Icon
                      as={StepIcon}
                      className={cn('size-3.5', iconColorClass)}
                    />
                  )}
                  <Text
                    className={cn(
                      'flex-1 text-xs',
                      step.status === 'completed'
                        ? 'text-muted'
                        : 'text-foreground',
                    )}
                  >
                    {step.title}
                  </Text>
                </View>
              );
            })}
          </Accordion.Content>
        </Accordion.Item>
      </Accordion>
    </View>
  );
});
