import React, { useEffect } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchIconButton } from '../Actions';
import { OrchEmptyState } from '../Feedback';
import { OrchCenteredLoader } from '../Progress';
import { OrchSheetHeader } from '../ScreenLayout';
import { useSessionStore } from '../../data/sessionStore';
import { Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { CodeTextStyle, OrchTextStyles } from '../../theme/typography';

export function ToolRulesSheet() {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const policies = useSessionStore((s) => s.policies);
  const policiesLoading = useSessionStore((s) => s.policiesLoading);
  const deletingPolicyId = useSessionStore((s) => s.deletingPolicyId);
  const loadPolicies = useSessionStore((s) => s.loadPolicies);
  const deletePolicy = useSessionStore((s) => s.deletePolicy);

  useEffect(() => {
    void loadPolicies();
  }, [loadPolicies]);

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.surfaceContainerLow }]}
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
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
            {policies.map((p) => {
              const deleting = deletingPolicyId === p.id;
              return (
                <View
                  key={p.id}
                  style={[
                    styles.policyCard,
                    { backgroundColor: colors.surfaceContainerHigh },
                  ]}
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
                    loading={deleting}
                    disabled={deleting}
                    accessibilityLabel="Delete tool rule"
                    onPress={() => void deletePolicy(p.id)}
                  />
                </View>
              );
            })}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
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
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  policyText: {
    flex: 1,
    gap: 3,
  },
});
