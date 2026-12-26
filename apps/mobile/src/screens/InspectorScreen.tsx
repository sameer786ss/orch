import { basenameOfPath } from '@orch/api-client/pure';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { ArrowLeft, Terminal, X } from 'lucide-react-native';
import React, { useLayoutEffect, useMemo } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArtifactPanelContent } from '@/components/ArtifactPanelContent';
import { WorkPanelContent } from '@/components/chat/WorkPanelContent';
import { FilesPanelContent } from '@/components/sheets/FilesPanelContent';
import { TerminalPanelContent } from '@/components/sheets/TerminalPanelContent';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { useChatStore } from '@/data/chatStore';
import { resolveChatWorkspaceUriSnapshot } from '@/data/selectors';
import { useSessionStore } from '@/data/sessionStore';
import { LAYOUT, useAppTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import type { InspectorTarget, RootStackParamList } from '@/navigation/types';
import { workspaceDisplayName } from '@/utils/workspaceDisplay';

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
  const isTerminal = target.type === 'terminal';
  const meta = inspectorHeaderMeta(target, workspaceName);

  return (
    <View
      className={cn(
        'border-border border-l',
        isTerminal ? 'bg-terminal' : 'bg-background'
      )}
      style={{ width: LAYOUT.SUPPORTING_PANE_WIDTH }}
    >
      <View
        className={cn(
          'h-13 flex-row items-center gap-1.5 border-b px-2.5',
          isTerminal ? 'border-terminal-divider' : 'border-border'
        )}
      >
        {canGoBack ? (
          <Button
            variant="ghost"
            size="icon-xs"
            accessibilityLabel="Back in inspector"
            onPress={onBack}
          >
            <Icon
              as={ArrowLeft}
              className={cn(
                'size-4.5',
                isTerminal ? 'text-terminal-foreground' : 'text-foreground'
              )}
            />
          </Button>
        ) : null}
        <View className="flex-1 px-1">
          <Text
            numberOfLines={1}
            className={cn(
              'text-[15px] font-semibold',
              isTerminal ? 'text-terminal-foreground' : 'text-foreground'
            )}
          >
            {meta.title}
          </Text>
          {meta.subtitle ? (
            <Text
              numberOfLines={1}
              className={cn(
                'text-xs',
                isTerminal ? 'text-terminal-muted' : 'text-muted-foreground'
              )}
            >
              {meta.subtitle}
            </Text>
          ) : null}
        </View>
        <Button
          variant="ghost"
          size="icon-xs"
          accessibilityLabel="Close panel"
          onPress={onClose}
        >
          <Icon
            as={X}
            className={cn(
              'size-4.5',
              isTerminal ? 'text-terminal-foreground' : 'text-foreground'
            )}
          />
        </Button>
      </View>
      <View className="flex-1">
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
  const { isDark, colors } = useAppTheme();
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
    const bg = isTerminal ? colors.terminal : colors.background;
    const fg = isTerminal ? colors.terminalForeground : colors.foreground;

    navigation.setOptions({
      headerStyle: { backgroundColor: bg },
      headerTintColor: fg,
      headerTitle: () => (
        <View className="max-w-[220px]">
          <Text
            numberOfLines={1}
            className={cn(
              'text-base font-semibold',
              isTerminal ? 'text-terminal-foreground' : 'text-foreground'
            )}
          >
            {title}
          </Text>
          {subtitle ? (
            <Text
              numberOfLines={1}
              className={cn(
                'text-xs',
                isTerminal ? 'text-terminal-muted' : 'text-muted-foreground'
              )}
            >
              {subtitle}
            </Text>
          ) : null}
        </View>
      ),
      headerRight:
        target.type === 'files' && hasChatInStack
          ? () => (
              <Button
                variant="ghost"
                size="icon-sm"
                accessibilityLabel="Sandbox terminal"
                onPress={() =>
                  navigation.push('Inspector', {
                    target: {
                      type: 'terminal',
                      workspaceUri: target.workspaceUri,
                    },
                  })
                }
              >
                <Icon
                  as={Terminal}
                  className={cn(
                    'size-5',
                    isTerminal ? 'text-terminal-foreground' : 'text-foreground'
                  )}
                />
              </Button>
            )
          : undefined,
    });
  }, [
    navigation,
    isTerminal,
    colors.background,
    colors.foreground,
    colors.terminal,
    colors.terminalForeground,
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
      className={cn('flex-1', isTerminal ? 'bg-terminal' : 'bg-background')}
      style={{ paddingBottom: isTerminal ? 0 : insets.bottom }}
    >
      <StatusBar style={isTerminal || isDark ? 'light' : 'dark'} />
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
