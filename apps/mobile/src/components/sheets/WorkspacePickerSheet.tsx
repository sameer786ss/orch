import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Surface, Text } from 'react-native-paper';
import { OrchButton } from '../Actions';
import { OrchEmptyState } from '../Feedback';
import { OrchTile } from '../Identity';
import { OrchSheet, OrchSheetHeader } from '../SheetLayout';
import { useChatStore } from '../../data/chatStore';
import { useSessionStore } from '../../data/sessionStore';
import { GitHubIcon } from '../../icons/BrandSvgs';
import { Symbol, Symbols } from '../../icons/Symbols';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '../../utils/workspaceDisplay';

export function WorkspacePickerSheet({
  visible,
  onDismiss,
  onNewWorkspace,
}: {
  visible: boolean;
  onDismiss: () => void;
  onNewWorkspace: () => void;
}) {
  const { colors } = useOrchTheme();
  const workspaces = useSessionStore((s) => s.workspaces);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const draftWorkspaceUri = useChatStore((s) => s.draftWorkspaceUri);
  const setDraftWorkspace = useChatStore((s) => s.setDraftWorkspace);

  const selectedUri = draftWorkspaceUri ?? activeWorkspaceUri;

  return (
    <OrchSheet visible={visible} onDismiss={onDismiss} scrollable>
      <OrchSheetHeader
        title="Workspace"
        trailing={
          <OrchButton
            label="New"
            variant="tonal"
            size="extra-small"
            glyph={Symbols.Add}
            onPress={() => {
              onDismiss();
              onNewWorkspace();
            }}
          />
        }
      />
      <View style={styles.list}>
        {workspaces.length === 0 ? (
          <OrchEmptyState
            glyph={Symbols.FolderOpen}
            title="No workspaces yet"
            subtitle="Create a sandbox or clone a GitHub repo to get started."
            actionLabel="New workspace"
            onAction={() => {
              onDismiss();
              onNewWorkspace();
            }}
          />
        ) : (
          workspaces.map((ws) => {
            const selected = ws.workspaceUri === selectedUri;
            return (
              <Surface
                key={ws.workspaceUri}
                elevation={0}
                backgroundColor={
                  selected
                    ? colors.surfaceContainerHighest
                    : colors.surfaceContainerHigh
                }
                borderRadius={OrchShapes.large}
                style={[
                  styles.rowCard,
                  { borderColor: selected ? colors.primary : 'transparent' },
                ]}
              >
                <Pressable
                  onPress={() => {
                    void setDraftWorkspace(ws.workspaceUri);
                    onDismiss();
                  }}
                  style={styles.rowTap}
                >
                  {ws.repoUrl ? (
                    <View
                      style={[
                        styles.iconTile,
                        { backgroundColor: colors.surfaceContainer },
                      ]}
                    >
                      <GitHubIcon size={20} color={colors.onSurface} />
                    </View>
                  ) : (
                    <OrchTile
                      glyph={Symbols.FolderOpen}
                      color={colors.primary}
                      size={38}
                    />
                  )}
                  <View style={styles.rowText}>
                    <Text
                      numberOfLines={1}
                      style={[OrchTextStyles.titleSmall, { color: colors.onSurface }]}
                    >
                      {workspaceDisplayName(ws)}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        OrchTextStyles.bodySmall,
                        { color: colors.onSurfaceVariant },
                      ]}
                    >
                      {workspaceSecondaryLabel(ws)}
                    </Text>
                  </View>
                  {selected ? (
                    <Symbol
                      glyph={Symbols.CheckCircle}
                      size={20}
                      color={colors.primary}
                      filled
                    />
                  ) : null}
                </Pressable>
              </Surface>
            );
          })
        )}
      </View>
    </OrchSheet>
  );
}

const styles = StyleSheet.create({
  list: {
    paddingHorizontal: OrchDimens.PageGutter,
    gap: 8,
  },
  rowCard: {
    borderRadius: OrchShapes.large,
    borderWidth: 1,
    overflow: 'hidden',
  },
  rowTap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  iconTile: {
    width: 38,
    height: 38,
    borderRadius: OrchShapes.medium,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
});
