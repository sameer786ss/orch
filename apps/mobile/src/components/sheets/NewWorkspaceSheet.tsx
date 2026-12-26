import React, { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Switch, Text } from 'react-native-paper';
import type { WorkspaceRefDto } from '@orch/api-client';
import { OrchButton } from '../Actions';
import { OrchNotice } from '../Feedback';
import { OrchField } from '../Fields';
import { OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useSessionStore } from '../../data/sessionStore';
import { OrchDimens, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';

export function NewWorkspaceSheet({
  visible,
  onDismiss,
  onCreated,
}: {
  visible: boolean;
  onDismiss: () => void;
  onCreated?: (ws: WorkspaceRefDto) => void;
}) {
  const { colors } = useOrchTheme();
  const createWorkspace = useSessionStore((s) => s.createWorkspace);
  const creatingWorkspace = useSessionStore((s) => s.creatingWorkspace);

  const [label, setLabel] = useState('');
  const [repoUrl, setRepoUrl] = useState('');
  const [initGit, setInitGit] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) {
      setLabel('');
      setRepoUrl('');
      setInitGit(true);
      setError(null);
    }
  }, [visible]);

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
      onDismiss();
      onCreated?.(ws);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to create workspace',
      );
    }
  };

  return (
    <OrchSheet visible={visible} onDismiss={onDismiss} scrollable>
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
            <Switch value={initGit} onValueChange={setInitGit} />
          </View>
        ) : null}

        <View style={styles.actions}>
          <OrchButton label="Cancel" variant="text" onPress={onDismiss} />
          <OrchButton
            label="Create workspace"
            loading={creatingWorkspace}
            disabled={creatingWorkspace || !label.trim()}
            onPress={() => void handleSubmit()}
          />
        </View>
      </View>
    </OrchSheet>
  );
}

const styles = StyleSheet.create({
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
