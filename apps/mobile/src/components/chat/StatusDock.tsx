import type { ThreadStatusDto } from '@orch/api-client';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
} from 'lucide-react-native';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { LAYOUT } from '@/lib/theme';
import { cn } from '@/lib/utils';

export const StatusDock = React.memo(function StatusDock({
  status,
}: {
  status: ThreadStatusDto | null;
}) {
  const [expanded, setExpanded] = useState(false);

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
      <Collapsible
        open={expanded}
        onOpenChange={setExpanded}
        className="border-border bg-card overflow-hidden rounded-2xl border px-3.5 py-2.5"
      >
        <CollapsibleTrigger asChild>
          <Pressable className="flex-row items-center gap-2 active:opacity-80">
            {currentStep?.status === 'in_progress' ? (
              <ActivityIndicator size={14} colorClassName="text-primary" animating />
            ) : (
              <Icon
                as={CheckCircle2}
                className={cn(
                  'size-4',
                  doneCount === totalCount
                    ? 'text-success'
                    : 'text-muted-foreground'
                )}
              />
            )}
            <Text
              numberOfLines={1}
              className="text-foreground flex-1 text-xs font-medium"
            >
              {status.title || currentStep?.title || 'Task progress'}
            </Text>
            <Text className="text-muted-foreground text-xs">
              {doneCount}/{totalCount}
            </Text>
            <Icon
              as={expanded ? ChevronUp : ChevronDown}
              className="text-muted-foreground size-4.5"
            />
          </Pressable>
        </CollapsibleTrigger>

        <CollapsibleContent className="gap-1.5 pt-2">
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
                  ? 'text-destructive'
                  : step.status === 'in_progress'
                    ? 'text-primary'
                    : 'text-muted-foreground';

            return (
              <View key={step.id} className="flex-row items-center gap-2">
                {step.status === 'in_progress' ? (
                  <ActivityIndicator size={13} colorClassName="text-primary" animating />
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
                      ? 'text-muted-foreground'
                      : 'text-foreground'
                  )}
                >
                  {step.title}
                </Text>
              </View>
            );
          })}
        </CollapsibleContent>
      </Collapsible>
    </View>
  );
});
