import { formatTokens, getClientConstants } from '@orch/api-client/pure';
import React from 'react';
import Svg, { Circle } from 'react-native-svg';
import { Button } from 'heroui-native';
import { useChatStore } from '@/data/chatStore';
import { useActiveChatModel } from '@/data/selectors';
import { useAppTheme } from '@/lib/theme';

export const ContextRingButton = React.memo(function ContextRingButton({
  onPress,
}: {
  onPress: () => void;
}) {
  const { colors } = useAppTheme();
  const promptTokens = useChatStore((s) => s.timeline.promptTokens);
  const eventContextWindow = useChatStore((s) => s.timeline.contextWindow);
  const { model } = useActiveChatModel();

  const contextWindow = eventContextWindow || model?.contextWindow || 0;
  const compactionThresholdPct = getClientConstants().compactionThresholdPct;

  const pct =
    contextWindow > 0
      ? Math.min(100, Math.max(0, Math.round((promptTokens / contextWindow) * 100)))
      : 0;

  const size = 20;
  const strokeWidth = 2.25;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - pct / 100);

  const ringColor =
    pct >= compactionThresholdPct
      ? colors.destructive
      : pct >= 65
        ? colors.warning
        : colors.primary;

  const label =
    contextWindow > 0
      ? `Context ${formatTokens(promptTokens)} of ${formatTokens(contextWindow)} (${pct}%)`
      : 'Context';

  return (
    <Button
      variant="ghost"
      size="sm"
      isIconOnly
      accessibilityLabel={label}
      onPress={onPress}
    >
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          stroke={colors.input}
          strokeWidth={strokeWidth}
          fill="none"
        />
        {pct > 0 ? (
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={ringColor}
            strokeWidth={strokeWidth}
            strokeDasharray={`${circumference} ${circumference}`}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            fill="none"
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        ) : null}
      </Svg>
    </Button>
  );
});
