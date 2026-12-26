import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchField } from '../Fields';
import { confirmDeleteThread } from '../RunList';
import { OrchSheetHeader } from '../ScreenLayout';
import { useChatStore } from '../../data/chatStore';
import { Symbols } from '../../icons/Symbols';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, useOrchTheme } from '../../theme/theme';

export function RenameRunSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'RenameRunSheet'>>();
  const { colors } = useOrchTheme();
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

  const handleDelete = () => {
    confirmDeleteThread(thread, () => {
      navigation.goBack();
      void deleteThread(thread.id);
    });
  };

  return (
    <View
      style={[
        styles.root,
        {
          backgroundColor: colors.surfaceContainerLow,
          paddingBottom: Math.max(20, insets.bottom + 12),
        },
      ]}
    >
      <OrchSheetHeader
        title="Rename run"
        subtitle={thread.workspaceLabel || 'Workspace'}
      />
      <View style={styles.body}>
        {error ? <OrchNotice message={error} tone="error" /> : null}
        <OrchField
          value={title}
          onChangeText={setTitle}
          placeholder="Run title"
          autoFocus
          autoCapitalize="sentences"
          returnKeyType="done"
          onSubmitEditing={() => void handleSave()}
        />
        <View style={styles.actions}>
          <OrchButton
            label="Delete"
            variant="text"
            glyph={Symbols.Delete}
            onPress={handleDelete}
          />
          <View style={styles.rightActions}>
            <OrchButton
              label="Cancel"
              variant="text"
              onPress={() => navigation.goBack()}
            />
            <OrchButton
              label="Save"
              loading={saving}
              disabled={!title.trim() || saving}
              onPress={() => void handleSave()}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    paddingTop: 6,
  },
  body: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 14,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  rightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
});
