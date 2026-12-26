import { Shield, Trash2 } from 'lucide-react-native';
import React, { useEffect } from 'react';
import { ActivityIndicator, ScrollView, Text as RNText, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useSessionStore } from '@/data/sessionStore';
import { FONT_MONO, useAppTheme } from '@/lib/theme';
import { EmptyState } from '../EmptyState';
import { SheetHeader } from '../SheetHeader';
import { CenteredLoader } from '../StatusIndicators';

export function ToolRulesSheet() {
  const { colors } = useAppTheme();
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
      className="bg-popover flex-1"
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <SheetHeader
        title="Tool approval rules"
        subtitle="Commands always allowed inside their workspace"
      />
      <View className="px-5 pb-3">
        {policiesLoading && policies.length === 0 ? (
          <View className="min-h-[140px]">
            <CenteredLoader />
          </View>
        ) : policies.length === 0 ? (
          <EmptyState
            icon={Shield}
            title="No saved tool rules"
            subtitle="When you allow a command always, it appears here so you can revoke it anytime."
          />
        ) : (
          <View className="gap-2">
            {policies.map((p) => {
              const deleting = deletingPolicyId === p.id;
              return (
                <Card
                  key={p.id}
                  className="bg-surface-high flex-row items-center gap-2.5 rounded-2xl border-0 px-3.5 py-3 shadow-none"
                >
                  <View className="flex-1 gap-0.5">
                    <RNText
                      numberOfLines={2}
                      style={{
                        fontFamily: FONT_MONO,
                        fontSize: 12.5,
                        lineHeight: 20,
                        color: colors.foreground,
                      }}
                    >
                      {p.pattern}
                    </RNText>
                    <Text numberOfLines={1} className="text-muted-foreground text-xs">
                      {p.workspaceUri}
                    </Text>
                  </View>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={deleting}
                    accessibilityLabel="Delete tool rule"
                    onPress={() => void deletePolicy(p.id)}
                  >
                    {deleting ? (
                      <ActivityIndicator size={16} colorClassName="text-destructive" />
                    ) : (
                      <Icon as={Trash2} className="text-destructive size-4.5" />
                    )}
                  </Button>
                </Card>
              );
            })}
          </View>
        )}
      </View>
    </ScrollView>
  );
}
