import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchField } from '../Fields';
import { confirmDeleteThread } from '../RunList';
import { OrchSheetHeader } from '../ScreenLayout';
import { useChatStore } from '../../data/chatStore';
import { Symbol, Symbols } from '../../icons/Symbols';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function ChatMenuSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const startNewChat = useChatStore((s) => s.startNewChat);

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
      <OrchSheetHeader title="Run options" />
      <View style={styles.body}>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.surfaceContainerHigh },
          ]}
        >
          <Pressable
            onPress={() => {
              startNewChat();
              navigation.popTo('Chat', {
                threadId: undefined,
                workspaceUri: undefined,
              });
            }}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.row}
          >
            <Symbol glyph={Symbols.Add} size={20} color={colors.onSurface} />
            <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
              New run
            </Text>
          </Pressable>

          <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />

          <Pressable
            onPress={() => navigation.replace('UsageSheet')}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.row}
          >
            <Symbol glyph={Symbols.Memory} size={20} color={colors.onSurface} />
            <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
              Usage & budget
            </Text>
          </Pressable>

          <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />

          <Pressable
            onPress={() => navigation.replace('ToolRulesSheet')}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.row}
          >
            <Symbol glyph={Symbols.Shield} size={20} color={colors.onSurface} />
            <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
              Tool approval rules
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export function RunActionsSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'RunActionsSheet'>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const deleteThread = useChatStore((s) => s.deleteThread);

  const thread = route.params.thread;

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
        title={thread.title || 'Untitled run'}
        subtitle={thread.workspaceLabel || 'Workspace'}
      />
      <View style={styles.body}>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.surfaceContainerHigh },
          ]}
        >
          <Pressable
            onPress={() => navigation.replace('RenameRunSheet', { thread })}
            android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
            style={styles.row}
          >
            <Symbol glyph={Symbols.Edit} size={20} color={colors.onSurface} />
            <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
              Rename run
            </Text>
          </Pressable>

          <View style={[styles.divider, { backgroundColor: colors.outlineVariant }]} />

          <Pressable
            onPress={handleDelete}
            android_ripple={{ color: `${colors.error}20`, foreground: true }}
            style={styles.row}
          >
            <Symbol glyph={Symbols.Delete} size={20} color={colors.error} />
            <Text style={[OrchTextStyles.bodyLarge, { color: colors.error }]}>
              Delete run
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export function RenameRunSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'RenameRunSheet'>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const renameThread = useChatStore((s) => s.renameThread);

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
      <OrchSheetHeader title="Rename run" />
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
  card: {
    borderRadius: OrchShapes.large,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 15,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
});
