import React, { useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchField } from '../Fields';
import { OrchSheetHeader } from '../ScreenLayout';
import { useChatStore } from '../../data/chatStore';
import { useSessionStore } from '../../data/sessionStore';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function NewWorkspaceSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'NewWorkspaceSheet'>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();

  const createWorkspace = useSessionStore((s) => s.createWorkspace);
  const creatingWorkspace = useSessionStore((s) => s.creatingWorkspace);
  const setDraftWorkspace = useChatStore((s) => s.setDraftWorkspace);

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
      if (route.params?.returnToChat) {
        void setDraftWorkspace(ws.workspaceUri);
      }
      navigation.goBack();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create workspace',
      );
    }
  };

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.surfaceContainerLow }]}
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <OrchSheetHeader
        title="New workspace"
        subtitle="Create a cloud sandbox or clone a repository"
      />
      <View style={styles.body}>
        {error ? <OrchNotice message={error} tone="error" /> : null}

        <OrchField
          label="Name"
          placeholder="my-project"
          value={label}
          onChangeText={setLabel}
          autoFocus
        />

        <OrchField
          label="Git repository URL (optional)"
          placeholder="https://github.com/owner/repo"
          value={repoUrl}
          onChangeText={setRepoUrl}
          keyboardType="url"
        />

        {!repoUrl.trim() ? (
          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
                Initialize Git repository
              </Text>
              <Text
                style={[
                  OrchTextStyles.bodySmall,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Creates a fresh git repo inside your sandbox
              </Text>
            </View>
            <Switch
              value={initGit}
              onValueChange={setInitGit}
              trackColor={{
                false: colors.surfaceContainerHighest,
                true: colors.primary,
              }}
              thumbColor={initGit ? colors.onPrimary : colors.outline}
            />
          </View>
        ) : null}

        <View style={styles.actions}>
          <OrchButton
            label="Cancel"
            variant="text"
            onPress={() => navigation.goBack()}
          />
          <OrchButton
            label="Create workspace"
            loading={creatingWorkspace}
            disabled={creatingWorkspace || !label.trim()}
            onPress={() => void handleSubmit()}
          />
        </View>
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
    gap: 14,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 4,
  },
  switchText: {
    flex: 1,
    gap: 2,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    paddingTop: 4,
  },
});
