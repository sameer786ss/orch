import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Trash2 } from 'lucide-react-native';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { LAYOUT } from '@/lib/theme';
import type { RootStackParamList } from '@/navigation/types';
import { showConfirmDialog } from '../ConfirmDialog';
import { NoticeBanner } from '../NoticeBanner';
import { SheetHeader } from '../SheetHeader';

export function RenameRunSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'RenameRunSheet'>>();
  const insets = useSafeAreaInsets();
  const renameThread = useChatStore((s) => s.renameThread);
  const deleteThread = useChatStore((s) => s.deleteThread);

  const thread = route.params.thread;
  const [title, setTitle] = useState(thread.title || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async () => {
    const clean = title.trim();
    if (!clean || saving) return;
    setSaving(true);
    setError(null);
    try {
      await renameThread(thread.id, clean);
      navigation.goBack();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rename run');
    } finally {
      setSaving(false);
    }
  };

  const handleRequestDelete = () => {
    showConfirmDialog({
      title: 'Delete run?',
      description: `Permanently remove "${thread.title || 'Untitled run'}" and its conversation history?`,
      confirmLabel: 'Delete',
      destructive: true,
      onConfirm: () => {
        navigation.goBack();
        void deleteThread(thread.id);
      },
    });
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
        className="flex-1"
      />
      <View
        className="bg-popover pt-2.5"
        style={{
          borderTopLeftRadius: LAYOUT.SHEET_TOP_RADIUS,
          borderTopRightRadius: LAYOUT.SHEET_TOP_RADIUS,
          paddingBottom: Math.max(20, insets.bottom + 12),
        }}
      >
        <View className="bg-input/70 mb-1 h-1 w-9 self-center rounded-full" />
        <SheetHeader
          title="Rename run"
          subtitle={thread.workspaceLabel || 'Workspace'}
        />
        <View className="gap-3.5 px-5">
          {error ? <NoticeBanner message={error} tone="error" /> : null}
          <Input
            value={title}
            onChangeText={setTitle}
            placeholder="Run title"
            autoFocus
            autoCapitalize="sentences"
            returnKeyType="done"
            onSubmitEditing={() => void handleSave()}
          />
          <View className="flex-row items-center justify-between gap-2">
            <Button
              variant="ghost"
              onPress={handleRequestDelete}
            >
              <Icon as={Trash2} className="text-destructive size-4" />
              <Text className="text-destructive">Delete</Text>
            </Button>
            <View className="flex-row items-center gap-2">
              <Button
                variant="ghost"
                onPress={() => navigation.goBack()}
              >
                <Text className="text-primary">Cancel</Text>
              </Button>
              <Button
                disabled={!title.trim() || saving}
                onPress={() => void handleSave()}
              >
                {saving ? (
                  <ActivityIndicator size={16} colorClassName="text-primary-foreground" />
                ) : null}
                <Text>Save</Text>
              </Button>
            </View>
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
