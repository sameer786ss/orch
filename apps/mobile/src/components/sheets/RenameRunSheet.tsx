import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { PortalHost } from '@rn-primitives/portal';
import { Trash2 } from 'lucide-react-native';
import React, { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import type { RootStackParamList } from '@/navigation/types';
import { InlineConfirmDialog } from '../ConfirmDialog';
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
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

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

  return (
    <View
      className="bg-popover pt-1.5"
      style={{ paddingBottom: Math.max(20, insets.bottom + 12) }}
    >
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
            className="rounded-full"
            onPress={() => setConfirmDeleteOpen(true)}
          >
            <Icon as={Trash2} className="text-destructive size-4" />
            <Text className="text-destructive">Delete</Text>
          </Button>
          <View className="flex-row items-center gap-2">
            <Button
              variant="ghost"
              className="rounded-full"
              onPress={() => navigation.goBack()}
            >
              <Text className="text-primary">Cancel</Text>
            </Button>
            <Button
              className="rounded-full"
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

      <InlineConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={setConfirmDeleteOpen}
        portalHost="rename-run-sheet"
        title="Delete run?"
        description={`Permanently remove "${thread.title || 'Untitled run'}" and its conversation history?`}
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          navigation.goBack();
          void deleteThread(thread.id);
        }}
      />
      <PortalHost name="rename-run-sheet" />
    </View>
  );
}
