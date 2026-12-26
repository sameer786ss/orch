import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import { OrchIconButton } from '../Actions';
import { OrchEmptyState } from '../Feedback';
import { OrchCenteredLoader } from '../Progress';
import { OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useSessionStore } from '../../data/sessionStore';
import { Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';

export function ToolRulesSheet({
  visible,
  onDismiss,
}: {
  visible: boolean;
  onDismiss: () => void;
}) {
  const { colors } = useOrchTheme();
  const policies = useSessionStore((s) => s.policies);
  const policiesLoading = useSessionStore((s) => s.policiesLoading);
  const loadPolicies = useSessionStore((s) => s.loadPolicies);
  const deletePolicy = useSessionStore((s) => s.deletePolicy);

  useEffect(() => {
    if (visible) {
      void loadPolicies();
    }
  }, [visible, loadPolicies]);

  return (
    <OrchSheet visible={visible} onDismiss={onDismiss} scrollable>
      <OrchSheetHeader
        title="Tool approval rules"
        subtitle="Commands always allowed inside their workspace"
      />
      <View style={styles.body}>
        {policiesLoading && policies.length === 0 ? (
          <View style={styles.loaderWrap}>
            <OrchCenteredLoader />
          </View>
        ) : policies.length === 0 ? (
          <OrchEmptyState
            glyph={Symbols.Shield}
            title="No saved tool rules"
            subtitle="When you allow a command always, it appears here so you can revoke it anytime."
          />
        ) : (
          <View style={styles.list}>
            {policies.map((p) => (
              <Surface
                key={p.id}
                elevation={0}
                backgroundColor={colors.surfaceContainerHigh}
                borderRadius={OrchShapes.large}
                style={styles.policyCard}
              >
                <View style={styles.policyText}>
                  <Text
                    numberOfLines={2}
                    style={[CodeTextStyle, { color: colors.onSurface }]}
                  >
                    {p.pattern}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[
                      OrchTextStyles.bodySmall,
                      { color: colors.onSurfaceVariant },
                    ]}
                  >
                    {p.workspaceUri}
                  </Text>
                </View>
                <OrchIconButton
                  glyph={Symbols.Delete}
                  size="extra-small"
                  color={colors.error}
                  accessibilityLabel="Delete tool rule"
                  onPress={() => void deletePolicy(p.id)}
                />
              </Surface>
            ))}
          </View>
        )}
      </View>
    </OrchSheet>
  );
}

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: OrchDimens.PageGutter,
    paddingBottom: 12,
  },
  loaderWrap: {
    minHeight: 140,
  },
  list: {
    gap: 8,
  },
  policyCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: OrchShapes.large,
    paddingLeft: 14,
    paddingRight: 8,
    paddingVertical: 12,
  },
  policyText: {
    flex: 1,
    gap: 3,
  },
});
