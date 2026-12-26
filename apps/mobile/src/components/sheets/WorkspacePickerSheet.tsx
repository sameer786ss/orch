import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CheckCircle2, FolderOpen, Plus } from 'lucide-react-native';
import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useSessionStore } from '@/data/sessionStore';
import { useWorkspaceFilesStore } from '@/data/workspaceFilesStore';
import { GitHubIcon } from '@/icons/BrandSvgs';
import { useAppTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { RootStackParamList } from '@/navigation/types';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '@/utils/workspaceDisplay';
import { EmptyState } from '../EmptyState';
import { SheetHeader } from '../SheetHeader';

export function WorkspacePickerSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();

  const workspaces = useSessionStore((s) => s.workspaces);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const setActiveWorkspaceUri = useSessionStore((s) => s.setActiveWorkspaceUri);
  const loadWorkspaceIndex = useWorkspaceFilesStore((s) => s.loadWorkspaceIndex);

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
        title="Workspace"
        trailing={
          <Button
            variant="secondary"
            size="xs"
            onPress={() => navigation.replace('NewWorkspaceSheet')}
          >
            <Icon as={Plus} className="text-secondary-foreground size-3.5" />
            <Text>New</Text>
          </Button>
        }
      />
      <View className="gap-2 px-5">
        {workspaces.length === 0 ? (
          <EmptyState
            icon={FolderOpen}
            title="No workspaces yet"
            subtitle="Create a sandbox or clone a GitHub repo to get started."
            actionLabel="New workspace"
            onAction={() => navigation.replace('NewWorkspaceSheet')}
          />
        ) : (
          workspaces.map((ws) => {
            const selected = ws.workspaceUri === activeWorkspaceUri;
            return (
              <Pressable
                key={ws.workspaceUri}
                onPress={() => {
                  void setActiveWorkspaceUri(ws.workspaceUri);
                  void loadWorkspaceIndex(ws.workspaceUri);
                  navigation.goBack();
                }}
                className={cn(
                  'overflow-hidden rounded-2xl border px-4 py-3 active:opacity-85',
                  selected
                    ? 'border-primary bg-surface-highest'
                    : 'bg-surface-high border-transparent'
                )}
              >
                <View className="flex-row items-center gap-3">
                  {ws.repoUrl ? (
                    <GitHubIcon size={22} color={colors.foreground} />
                  ) : (
                    <Icon as={FolderOpen} className="text-primary size-5.5" />
                  )}
                  <View className="flex-1 gap-0.5">
                    <Text numberOfLines={1} className="text-foreground text-[15px] font-semibold">
                      {workspaceDisplayName(ws)}
                    </Text>
                    <Text numberOfLines={1} className="text-muted-foreground text-xs">
                      {workspaceSecondaryLabel(ws)}
                    </Text>
                  </View>
                  {selected ? (
                    <Icon as={CheckCircle2} className="text-primary size-5" />
                  ) : null}
                </View>
              </Pressable>
            );
          })
        )}
      </View>
    </ScrollView>
  );
}
