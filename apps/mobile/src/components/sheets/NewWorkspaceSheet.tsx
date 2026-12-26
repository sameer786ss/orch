import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Text } from '@/components/ui/text';
import { useSessionStore } from '@/data/sessionStore';
import { useWorkspaceFilesStore } from '@/data/workspaceFilesStore';
import { LAYOUT } from '@/lib/theme';
import type { RootStackParamList } from '@/navigation/types';
import { NoticeBanner } from '../NoticeBanner';
import { SheetHeader } from '../SheetHeader';

export function NewWorkspaceSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const insets = useSafeAreaInsets();

  const createWorkspace = useSessionStore((s) => s.createWorkspace);
  const creatingWorkspace = useSessionStore((s) => s.creatingWorkspace);

  const [label, setLabel] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [initGit, setInitGit] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (!label.trim()) {
      setError('Workspace name is required');
      return;
    }
    setError(null);
    try {
      const ws = await createWorkspace({
        label: label.trim(),
        repoUrl: repoUrl.trim() || null,
        initGit: !repoUrl.trim() ? initGit : false,
      });
      void useWorkspaceFilesStore.getState().loadWorkspaceIndex(ws.workspaceUri);
      navigation.goBack();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create workspace',
      );
    }
  };

  return (
    <KeyboardAvoidingView
      behavior="padding"
      className="flex-1 justify-end bg-black/50"
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={() => navigation.goBack()}
        className="min-h-16 flex-1"
      />
      <View
        className="bg-popover max-h-[88%] pt-2.5"
        style={{
          borderTopLeftRadius: LAYOUT.SHEET_TOP_RADIUS,
          borderTopRightRadius: LAYOUT.SHEET_TOP_RADIUS,
        }}
      >
        <View className="bg-input/70 mb-1 h-1 w-9 self-center rounded-full" />
        <ScrollView
          contentContainerStyle={{
            paddingBottom: Math.max(20, insets.bottom + 12),
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <SheetHeader
            title="New workspace"
            subtitle="Create a cloud sandbox or clone a repository"
          />
          <View className="gap-3.5 px-5">
            {error ? <NoticeBanner message={error} tone="error" /> : null}

            <View className="gap-1.5">
              <Label className="text-muted-foreground text-xs">Name</Label>
              <Input
                placeholder="my-project"
                value={label}
                onChangeText={setLabel}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>

            <View className="gap-1.5">
              <Label className="text-muted-foreground text-xs">
                Git repository URL (optional)
              </Label>
              <Input
                placeholder="https://github.com/owner/repo"
                value={repoUrl}
                onChangeText={setRepoUrl}
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
              />
            </View>

            {!repoUrl.trim() ? (
              <View className="flex-row items-center justify-between gap-3 py-1">
                <View className="flex-1 gap-0.5">
                  <Text className="text-foreground text-[15.5px]">
                    Initialize Git repository
                  </Text>
                  <Text className="text-muted-foreground text-xs">
                    Creates a fresh git repo inside your sandbox
                  </Text>
                </View>
                <Switch checked={initGit} onCheckedChange={setInitGit} />
              </View>
            ) : null}

            <View className="flex-row justify-end gap-2 pt-1">
              <Button
                variant="ghost"
                onPress={() => navigation.goBack()}
              >
                <Text className="text-primary">Cancel</Text>
              </Button>
              <Button
                disabled={creatingWorkspace || !label.trim()}
                onPress={() => void handleSubmit()}
              >
                {creatingWorkspace ? (
                  <ActivityIndicator size={16} colorClassName="text-primary-foreground" />
                ) : null}
                <Text>Create workspace</Text>
              </Button>
            </View>
          </View>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}
