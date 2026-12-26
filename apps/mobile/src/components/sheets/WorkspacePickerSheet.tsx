import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchButton } from '../Actions';
import { OrchEmptyState } from '../Feedback';
import { OrchTile } from '../Identity';
import { OrchSheetHeader } from '../ScreenLayout';
import { useChatStore } from '../../data/chatStore';
import { useSessionStore } from '../../data/sessionStore';
import { GitHubIcon } from '../../icons/BrandSvgs';
import { Symbol, Symbols } from '../../icons/Symbols';
import type { RootStackParamList } from '../../navigation/types';
import { OrchDimens, OrchShapes, useOrchTheme } from '../../theme/theme';
import { OrchTextStyles } from '../../theme/typography';
import {
  workspaceDisplayName,
  workspaceSecondaryLabel,
} from '../../utils/workspaceDisplay';

export function WorkspacePickerSheet() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();

  const workspaces = useSessionStore((s) => s.workspaces);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const draftWorkspaceUri = useChatStore((s) => s.draftWorkspaceUri);
  const setDraftWorkspace = useChatStore((s) => s.setDraftWorkspace);

  const selectedUri = draftWorkspaceUri ?? activeWorkspaceUri;

  return (
    <ScrollView
      style={[styles.root, { backgroundColor: colors.surfaceContainerLow }]}
      contentContainerStyle={{
        paddingTop: 6,
        paddingBottom: Math.max(24, insets.bottom + 14),
      }}
      showsVerticalScrollIndicator={false}
    >
      <OrchSheetHeader
        title="Workspace"
        trailing={
          <OrchButton
            label="New"
            variant="tonal"
            size="extra-small"
            glyph={Symbols.Add}
            onPress={() =>
              navigation.replace('NewWorkspaceSheet', { returnToChat: true })
            }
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
            onAction={() =>
              navigation.replace('NewWorkspaceSheet', { returnToChat: true })
            }
          />
        ) : (
          workspaces.map((ws) => {
            const selected = ws.workspaceUri === selectedUri;
            return (
              <Pressable
                key={ws.workspaceUri}
                onPress={() => {
                  void setDraftWorkspace(ws.workspaceUri);
                  navigation.goBack();
                }}
                android_ripple={{ color: `${colors.onSurface}18`, foreground: true }}
                style={[
                  styles.rowCard,
                  {
                    backgroundColor: selected
                      ? colors.surfaceContainerHighest
                      : colors.surfaceContainerHigh,
                    borderColor: selected ? colors.primary : 'transparent',
                  },
                ]}
              >
                <View style={styles.rowTap}>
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
                </View>
              </Pressable>
            );
          })
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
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
