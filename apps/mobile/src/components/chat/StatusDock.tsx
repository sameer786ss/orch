import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import type { ThreadStatusDto } from '@orch/api-client';
import { OrchExpandable } from '../ScreenLayout';
import { OrchLoader } from '../Progress';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function StatusDock({
  status,
}: {
  status: ThreadStatusDto | null;
}) {
  const { colors, extra } = useOrchTheme();
  const [expanded, setExpanded] = useState(false);

  if (!status || status.steps.length === 0) return null;
  const doneCount = status.steps.filter((s) => s.status === 'completed').length;
  const totalCount = status.steps.length;
  const currentStep =
    status.steps.find((s) => s.status === 'in_progress') ??
    status.steps.find((s) => s.status === 'pending');

  return (
    <View style={styles.outer}>
      <Surface
        elevation={0}
        backgroundColor={colors.surfaceContainer}
        borderRadius={OrchShapes.large}
        style={[styles.card, { borderColor: colors.outlineVariant }]}
      >
        <Pressable
          onPress={() => setExpanded((e) => !e)}
          style={styles.headerRow}
        >
          {currentStep?.status === 'in_progress' ? (
            <OrchLoader size={14} color={colors.primary} />
          ) : (
            <Symbol
              glyph={Symbols.CheckCircle}
              size={16}
              color={doneCount === totalCount ? extra.success : colors.onSurfaceVariant}
              filled={doneCount === totalCount}
            />
          )}
          <Text
            numberOfLines={1}
            style={[
              OrchTextStyles.labelMedium,
              styles.title,
              { color: colors.onSurface },
            ]}
          >
            {status.title || currentStep?.title || 'Task progress'}
          </Text>
          <Text style={[OrchTextStyles.labelSmall, { color: colors.onSurfaceVariant }]}>
            {doneCount}/{totalCount}
          </Text>
          <Symbol
            glyph={expanded ? Symbols.ExpandLess : Symbols.ExpandMore}
            size={18}
            color={colors.onSurfaceVariant}
          />
        </Pressable>

        <OrchExpandable expanded={expanded}>
          <View style={styles.stepsList}>
            {status.steps.map((step) => {
              const glyph =
                step.status === 'completed'
                  ? Symbols.CheckCircle
                  : step.status === 'failed'
                    ? Symbols.Error
                    : Symbols.RadioButtonUnchecked;
              const tint =
                step.status === 'completed'
                  ? extra.success
                  : step.status === 'failed'
                    ? colors.error
                    : step.status === 'in_progress'
                      ? colors.primary
                      : colors.onSurfaceVariant;
              return (
                <View key={step.id} style={styles.stepRow}>
                  {step.status === 'in_progress' ? (
                    <OrchLoader size={13} color={colors.primary} />
                  ) : (
                    <Symbol
                      glyph={glyph}
                      size={15}
                      color={tint}
                      filled={step.status === 'completed'}
                    />
                  )}
                  <Text
                    style={[
                      OrchTextStyles.bodySmall,
                      {
                        color:
                          step.status === 'completed'
                            ? colors.onSurfaceVariant
                            : colors.onSurface,
                        flex: 1,
                      },
                    ]}
                  >
                    {step.title}
                  </Text>
                </View>
              );
            })}
          </View>
        </OrchExpandable>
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
    borderRadius: OrchShapes.large,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    flex: 1,
  },
  stepsList: {
    paddingTop: 8,
    gap: 6,
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
