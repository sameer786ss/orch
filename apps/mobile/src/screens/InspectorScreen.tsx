import React, { useLayoutEffect, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { basenameOfPath } from '@orch/api-client/pure';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchIconButton } from '../components/Actions';
import { ArtifactPanelContent } from '../components/ArtifactPanelContent';
import { WorkPanelContent } from '../components/chat/WorkPanelContent';
import { FilesPanelContent } from '../components/sheets/FilesPanelContent';
import { TerminalPanelContent } from '../components/sheets/TerminalPanelContent';
import { useChatStore } from '../data/chatStore';
import { resolveChatWorkspaceUriSnapshot } from '../data/selectors';
import { useSessionStore } from '../data/sessionStore';
import { Symbols } from '../icons/Symbols';
import type { InspectorTarget, RootStackParamList } from '../navigation/types';
import { TerminalBackground, TerminalForeground } from '../theme/colors';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { workspaceDisplayName } from '../utils/workspaceDisplay';

export function insertChatMention(filePath: string): void {
  const cur = useChatStore.getState().promptText;
  const sep = cur && !cur.endsWith(' ') && !cur.endsWith('\n') ? ' ' : '';
  useChatStore.getState().setPromptText(`${cur}${sep}@${filePath} `);
}

export function inspectorHeaderMeta(
  target: InspectorTarget,
  workspaceName: string | undefined,
): { title: string; subtitle?: string } {
  switch (target.type) {
    case 'files':
      return { title: 'Files', subtitle: workspaceName };
    case 'terminal':
      return { title: 'Terminal', subtitle: workspaceName };
    case 'work':
      return { title: 'Activity' };
    case 'artifact':
      return {
        title:
          target.request.title ||
          basenameOfPath(target.request.path) ||
          'File',
        subtitle: target.request.path,
      };
  }
}

export function InspectorPanelBody({
  target,
  onOpenArtifact,
  onMentionPath,
  allowMention = false,
}: {
  target: InspectorTarget;
  onOpenArtifact: (nextTarget: InspectorTarget) => void;
  onMentionPath: (path: string) => void;
  allowMention?: boolean;
}) {
  const showSnackbar = useSessionStore((s) => s.showSnackbar);

  switch (target.type) {
    case 'files':
      return (
        <FilesPanelContent
          workspaceUri={target.workspaceUri}
          onOpenArtifact={({ path, title, workspaceUri }) =>
            onOpenArtifact({
              type: 'artifact',
              request: { path, title, workspaceUri },
              allowMention,
            })
          }
        />
      );
    case 'terminal':
      return <TerminalPanelContent workspaceUri={target.workspaceUri} />;
    case 'work':
      return (
        <WorkPanelContent
          runId={target.runId}
          blockId={target.blockId}
          threadId={target.threadId}
          onOpenFile={(path, title) => {
            onOpenArtifact({
              type: 'artifact',
              request: {
                path,
                title,
                workspaceUri: resolveChatWorkspaceUriSnapshot(),
              },
              allowMention,
            });
          }}
        />
      );
    case 'artifact':
      return (
        <ArtifactPanelContent
          request={target.request}
          allowMention={target.allowMention ?? allowMention}
          onMentionPath={onMentionPath}
          onSnackbar={showSnackbar}
          onOpenArtifact={(req) =>
            onOpenArtifact({
              type: 'artifact',
              request: req,
              allowMention: target.allowMention ?? allowMention,
            })
          }
        />
      );
  }
}

export function DockedInspectorPane({
  target,
  workspaceName,
  canGoBack,
  onBack,
  onClose,
  onOpenArtifact,
  onMentionPath,
}: {
  target: InspectorTarget;
  workspaceName: string | undefined;
  canGoBack: boolean;
  onBack: () => void;
  onClose: () => void;
  onOpenArtifact: (nextTarget: InspectorTarget) => void;
  onMentionPath: (path: string) => void;
}) {
  const { colors } = useOrchTheme();
  const isTerminal = target.type === 'terminal';
  const meta = inspectorHeaderMeta(target, workspaceName);
  const fg = isTerminal ? TerminalForeground : colors.onSurface;
  const subFg = isTerminal ? '#A9A29C' : colors.onSurfaceVariant;

  return (
    <View
      style={[
        styles.dockedPane,
        {
          borderLeftColor: colors.outlineVariant,
          backgroundColor: isTerminal ? TerminalBackground : colors.background,
        },
      ]}
    >
      <View
        style={[
          styles.dockedHeader,
          {
            borderBottomColor: isTerminal
              ? 'rgba(255,255,255,0.08)'
              : colors.outlineVariant,
          },
        ]}
      >
        {canGoBack ? (
          <OrchIconButton
            glyph={Symbols.ArrowBack}
            size="extra-small"
            color={fg}
            accessibilityLabel="Back in inspector"
            onPress={onBack}
          />
        ) : null}
        <View style={styles.dockedTitleWrap}>
          <Text numberOfLines={1} style={[OrchTextStyles.titleSmall, { color: fg }]}>
            {meta.title}
          </Text>
          {meta.subtitle ? (
            <Text numberOfLines={1} style={[OrchTextStyles.bodySmall, { color: subFg }]}>
              {meta.subtitle}
            </Text>
          ) : null}
        </View>
        <OrchIconButton
          glyph={Symbols.Close}
          size="extra-small"
          color={fg}
          accessibilityLabel="Close panel"
          onPress={onClose}
        />
      </View>
      <View style={styles.body}>
        <InspectorPanelBody
          target={target}
          allowMention
          onOpenArtifact={onOpenArtifact}
          onMentionPath={onMentionPath}
        />
      </View>
    </View>
  );
}

export function InspectorScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Inspector'>>();
  const { dark, colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const workspaces = useSessionStore((s) => s.workspaces);
  const target = route.params.target;

  const isTerminal = target.type === 'terminal';

  const workspaceName = useMemo(() => {
    const uri =
      target.type === 'files' || target.type === 'terminal'
        ? target.workspaceUri
        : target.type === 'artifact'
          ? target.request.workspaceUri
          : null;
    if (!uri) return undefined;
    const ws = workspaces.find((w) => w.workspaceUri === uri);
    return ws ? workspaceDisplayName(ws) : undefined;
  }, [target, workspaces]);

  const { title, subtitle } = inspectorHeaderMeta(target, workspaceName);

  const hasChatInStack = navigation
    .getState()
    .routes.some((r) => r.name === 'Chat');

  useLayoutEffect(() => {
    const bg = isTerminal ? TerminalBackground : colors.background;
    const fg = isTerminal ? TerminalForeground : colors.onSurface;
    const subFg = isTerminal ? '#A9A29C' : colors.onSurfaceVariant;

    navigation.setOptions({
      headerStyle: { backgroundColor: bg },
      headerTintColor: fg,
      headerTitle: () => (
        <View style={styles.headerTitleWrap}>
          <Text numberOfLines={1} style={[OrchTextStyles.titleMedium, { color: fg }]}>
            {title}
          </Text>
          {subtitle ? (
            <Text numberOfLines={1} style={[OrchTextStyles.bodySmall, { color: subFg }]}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      ),
      headerRight:
        target.type === 'files' && hasChatInStack
          ? () => (
              <OrchIconButton
                glyph={Symbols.Terminal}
                color={fg}
                accessibilityLabel="Sandbox terminal"
                onPress={() =>
                  navigation.push('Inspector', {
                    target: {
                      type: 'terminal',
                      workspaceUri: target.workspaceUri,
                    },
                  })
                }
              />
            )
          : undefined,
    });
  }, [
    navigation,
    isTerminal,
    colors.background,
    colors.onSurface,
    colors.onSurfaceVariant,
    title,
    subtitle,
    target,
    hasChatInStack,
  ]);

  const handleMentionPath = (path: string) => {
    insertChatMention(path);
    if (hasChatInStack) {
      navigation.popTo('Chat');
    } else {
      navigation.goBack();
    }
  };

  return (
    <View
      style={[
        styles.body,
        {
          backgroundColor: isTerminal ? TerminalBackground : colors.background,
          paddingBottom: isTerminal ? 0 : insets.bottom,
        },
      ]}
    >
      <StatusBar style={isTerminal || dark ? 'light' : 'dark'} />
      <InspectorPanelBody
        target={target}
        allowMention={hasChatInStack}
        onOpenArtifact={(nextTarget) =>
          navigation.push('Inspector', { target: nextTarget })
        }
        onMentionPath={handleMentionPath}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: {
    flex: 1,
  },
  headerTitleWrap: {
    maxWidth: 220,
  },
  dockedPane: {
    width: OrchDimens.SupportingPaneWidth,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  dockedHeader: {
    height: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dockedTitleWrap: {
    flex: 1,
    paddingHorizontal: 4,
  },
});
