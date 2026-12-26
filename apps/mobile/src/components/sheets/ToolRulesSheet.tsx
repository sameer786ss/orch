import { Shield, Trash2 } from 'lucide-react-native';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useSessionStore } from '@/data/sessionStore';
import { showConfirmDialog } from '../ConfirmDialog';
import { EmptyState } from '../EmptyState';
import { NoticeBanner } from '../NoticeBanner';
import { SheetHeader } from '../SheetHeader';
import { CenteredLoader } from '../StatusIndicators';

export function ToolRulesSheet() {
  const insets = useSafeAreaInsets();
  const policies = useSessionStore((s) => s.policies);
  const policiesLoading = useSessionStore((s) => s.policiesLoading);
  const deletingPolicyId = useSessionStore((s) => s.deletingPolicyId);
  const loadPolicies = useSessionStore((s) => s.loadPolicies);
  const deletePolicy = useSessionStore((s) => s.deletePolicy);
  const [deleteError, setDeleteError] = useState<string | null>(null);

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
      <View className="gap-3 px-5 pb-3">
        {deleteError ? (
          <NoticeBanner
            message={deleteError}
            tone="error"
            actionLabel="Dismiss"
            onAction={() => setDeleteError(null)}
          />
        ) : null}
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
                  padding="compact"
                  className="flex-row items-center rounded-2xl py-3"
                >
                  <View className="flex-1 gap-0.5">
                    <Text
                      numberOfLines={2}
                      className="text-foreground font-mono text-[12.5px] leading-5"
                    >
                      {p.pattern}
                    </Text>
                    <Text numberOfLines={1} className="text-muted-foreground text-xs">
                      {p.workspaceUri}
                    </Text>
                  </View>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    disabled={deleting}
                    accessibilityLabel="Delete tool rule"
                    onPress={() =>
                      showConfirmDialog({
                        title: 'Remove tool rule?',
                        description: `Stop automatically allowing "${p.pattern}" in this workspace?`,
                        confirmLabel: 'Remove',
                        destructive: true,
                        onConfirm: () => {
                          setDeleteError(null);
                          void deletePolicy(p.id).catch((err) => {
                            setDeleteError(
                              err instanceof Error ? err.message : 'Failed to delete rule',
                            );
                          });
                        },
                      })
                    }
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
