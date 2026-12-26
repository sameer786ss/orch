import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import {
  DarkTheme as NavDarkTheme,
  DefaultTheme as NavLightTheme,
  NavigationContainer,
  createNavigationContainerRef,
  useFocusEffect,
  useNavigation,
  type Theme as NavTheme,
} from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackNavigationProp,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import type { WorkspaceRefDto } from '@orch/api-client';
import { ArtifactPanelContent } from './components/ArtifactPanelContent';
import { HomeTopBar, OrchTabBar, type HomeTab } from './components/HomeChrome';
import { OrchScaffold, OrchTopBar } from './components/ScreenLayout';
import { WorkPanelContent } from './components/chat/WorkPanelContent';
import { AccountSheet } from './components/sheets/AccountSheet';
import { AttachmentSheet } from './components/sheets/AttachmentSheet';
import { FilesPanelContent } from './components/sheets/FilesPanelContent';
import { ModelSheet } from './components/sheets/ModelSheet';
import { NewWorkspaceSheet } from './components/sheets/NewWorkspaceSheet';
import { TerminalPanelContent } from './components/sheets/TerminalPanelContent';
import { ToolRulesSheet } from './components/sheets/ToolRulesSheet';
import { UsageSheet } from './components/sheets/UsageSheet';
import { WorkspacePickerSheet } from './components/sheets/WorkspacePickerSheet';
import type { ArtifactRequest } from './data/artifactLoader';
import { useChatStore } from './data/chatStore';
import { useSessionStore } from './data/sessionStore';
import { useUpdateStore } from './data/updateStore';
import { Symbols } from './icons/Symbols';
import { OrchNative } from './native/OrchNative';
import { ChatScreen } from './screens/ChatScreen';
import { ConnectorsScreen } from './screens/ConnectorsScreen';
import { RunsScreen } from './screens/RunsScreen';
import { SearchScreen } from './screens/SearchScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { WorkspacesScreen } from './screens/WorkspacesScreen';
import { OrchDimens, useOrchAdaptiveInfo, useOrchTheme } from './theme/theme';

export type InspectorTarget =
  | { type: 'files'; workspaceUri: string }
  | { type: 'terminal'; workspaceUri: string }
  | { type: 'work'; runId: string; blockId: string }
  | { type: 'artifact'; request: ArtifactRequest; allowMention?: boolean };

export type RootStackParamList = {
  Home: undefined;
  Search: undefined;
  Workspace: { workspaceUri: string };
  Chat: undefined;
  Inspector: { target: InspectorTarget };
};

type SheetState =
  | 'account'
  | 'attach'
  | 'model'
  | 'workspacePicker'
  | 'newWorkspace'
  | 'usage'
  | 'toolRules'
  | null;

const Stack = createNativeStackNavigator<RootStackParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

function inspectorTitleFor(target: InspectorTarget): string {
  switch (target.type) {
    case 'files':
      return 'Files';
    case 'terminal':
      return 'Terminal';
    case 'work':
      return 'Activity';
    case 'artifact':
      return target.request.title || 'File';
  }
}

export function OrchApp() {
  const { colors, dark } = useOrchTheme();
  const { expanded } = useOrchAdaptiveInfo();
  const [activeSheet, setActiveSheet] = useState<SheetState>(null);
  const [dockedInspector, setDockedInspector] = useState<InspectorTarget | null>(null);
  const [, setDockedHistory] = useState<InspectorTarget[]>([]);
  const pendingThreadRef = useRef<string | null>(null);

  const navTheme = useMemo<NavTheme>(() => {
    const base = dark ? NavDarkTheme : NavLightTheme;
    return {
      ...base,
      dark,
      colors: {
        ...base.colors,
        primary: colors.primary,
        background: colors.background,
        card: colors.surface,
        text: colors.onSurface,
        border: colors.outlineVariant,
        notification: colors.primary,
      },
    };
  }, [dark, colors]);

  const navigateToChat = useCallback(() => {
    if (!navigationRef.isReady()) return;
    navigationRef.navigate('Chat');
  }, []);

  const openThreadAndNavigate = useCallback(
    (threadId: string) => {
      void useChatStore.getState().openThread(threadId);
      setDockedInspector(null);
      setDockedHistory([]);
      if (navigationRef.isReady()) {
        navigateToChat();
      } else {
        pendingThreadRef.current = threadId;
      }
    },
    [navigateToChat],
  );

  const startNewRunAndNavigate = useCallback(
    (workspaceUri?: string | null) => {
      useChatStore.getState().startNewChat(workspaceUri);
      setDockedInspector(null);
      setDockedHistory([]);
      navigateToChat();
    },
    [navigateToChat],
  );

  const openInspector = useCallback(
    (next: InspectorTarget, preferDocked: boolean) => {
      if (expanded && preferDocked) {
        setDockedInspector((prev) => {
          if (prev) setDockedHistory((h) => [...h, prev]);
          return next;
        });
        return;
      }
      if (navigationRef.isReady()) {
        navigationRef.navigate('Inspector', { target: next });
      }
    },
    [expanded],
  );

  const closeDockedInspector = useCallback(() => {
    setDockedHistory((h) => {
      if (h.length > 0) {
        const prev = h[h.length - 1]!;
        setDockedInspector(prev);
        return h.slice(0, -1);
      }
      setDockedInspector(null);
      return h;
    });
  }, []);

  // Notification tap routing
  useEffect(() => {
    const initialThread = OrchNative.getInitialThreadId();
    if (initialThread) {
      openThreadAndNavigate(initialThread);
    }
    const sub = OrchNative.addListener('onOpenThread', ({ threadId }) => {
      if (threadId) openThreadAndNavigate(threadId);
    });
    return () => sub.remove();
  }, [openThreadAndNavigate]);

  // Collapse docked inspector into stack screen if viewport shrinks from tablet to phone
  useEffect(() => {
    if (!expanded && dockedInspector) {
      setDockedInspector(null);
      setDockedHistory([]);
    }
  }, [expanded, dockedInspector]);

  const HomeRoute = useCallback(() => {
    return (
      <HomeScreen
        onOpenAccount={() => setActiveSheet('account')}
        onNewWorkspace={() => setActiveSheet('newWorkspace')}
        onOpenThread={openThreadAndNavigate}
        onStartNewRun={startNewRunAndNavigate}
      />
    );
  }, [openThreadAndNavigate, startNewRunAndNavigate]);

  const SearchRoute = useCallback(
    ({ navigation }: NativeStackScreenProps<RootStackParamList, 'Search'>) => (
      <SearchScreen
        onBack={() => navigation.goBack()}
        onOpenThread={openThreadAndNavigate}
      />
    ),
    [openThreadAndNavigate],
  );

  const WorkspaceRoute = useCallback(
    ({
      route,
      navigation,
    }: NativeStackScreenProps<RootStackParamList, 'Workspace'>) => (
      <WorkspaceScreen
        workspaceUri={route.params.workspaceUri}
        onBack={() => navigation.goBack()}
        onNewRun={startNewRunAndNavigate}
        onOpenThread={openThreadAndNavigate}
        onOpenFiles={(uri) =>
          openInspector({ type: 'files', workspaceUri: uri }, false)
        }
        onOpenTerminal={(uri) =>
          openInspector({ type: 'terminal', workspaceUri: uri }, false)
        }
      />
    ),
    [openInspector, openThreadAndNavigate, startNewRunAndNavigate],
  );

  const ChatRoute = useCallback(
    ({ navigation }: NativeStackScreenProps<RootStackParamList, 'Chat'>) => {
      return (
        <ChatWithSupportingPane
          dockedInspector={expanded ? dockedInspector : null}
          onCloseDocked={closeDockedInspector}
          onOpenInspector={(target) => openInspector(target, true)}
          onMention={(filePath) => {
            const chat = useChatStore.getState();
            const prefix = chat.promptText.trimEnd();
            chat.setPromptText(prefix ? `${prefix} @${filePath} ` : `@${filePath} `);
            setDockedInspector(null);
            setDockedHistory([]);
          }}
          onBack={() => navigation.goBack()}
          onNewChat={(wsUri) => startNewRunAndNavigate(wsUri)}
          onOpenModelSheet={() => setActiveSheet('model')}
          onOpenAttachSheet={() => setActiveSheet('attach')}
          onOpenWorkspacePicker={() => setActiveSheet('workspacePicker')}
          onOpenUsageSheet={() => setActiveSheet('usage')}
          onOpenToolRules={() => setActiveSheet('toolRules')}
        />
      );
    },
    [
      expanded,
      dockedInspector,
      closeDockedInspector,
      openInspector,
      startNewRunAndNavigate,
    ],
  );

  const InspectorRoute = useCallback(
    ({
      route,
      navigation,
    }: NativeStackScreenProps<RootStackParamList, 'Inspector'>) => (
      <InspectorScreen
        target={route.params.target}
        onBack={() => navigation.goBack()}
        onPushInspector={(next) => navigation.push('Inspector', { target: next })}
        onMention={(filePath) => {
          const chat = useChatStore.getState();
          const prefix = chat.promptText.trimEnd();
          chat.setPromptText(prefix ? `${prefix} @${filePath} ` : `@${filePath} `);
          navigation.navigate('Chat');
        }}
      />
    ),
    [],
  );

  const resolvedChatWsUri = useResolvedChatWorkspaceUri();

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <NavigationContainer
        ref={navigationRef}
        theme={navTheme}
        onReady={() => {
          const queued = pendingThreadRef.current;
          if (queued) {
            pendingThreadRef.current = null;
            openThreadAndNavigate(queued);
          }
        }}
      >
        <Stack.Navigator
          initialRouteName="Home"
          screenOptions={{
            headerShown: false,
            animation: 'default',
            contentStyle: { backgroundColor: colors.background },
          }}
        >
          <Stack.Screen name="Home" component={HomeRoute} />
          <Stack.Screen
            name="Search"
            component={SearchRoute}
            options={{ animation: 'fade_from_bottom' }}
          />
          <Stack.Screen name="Workspace" component={WorkspaceRoute} />
          <Stack.Screen name="Chat" component={ChatRoute} />
          <Stack.Screen name="Inspector" component={InspectorRoute} />
        </Stack.Navigator>
      </NavigationContainer>

      <AccountSheet
        visible={activeSheet === 'account'}
        onDismiss={() => setActiveSheet(null)}
        onOpenUsage={() => setActiveSheet('usage')}
        onOpenToolRules={() => setActiveSheet('toolRules')}
      />
      <AttachmentSheet
        visible={activeSheet === 'attach'}
        onDismiss={() => setActiveSheet(null)}
        onBrowseWorkspaceFiles={
          resolvedChatWsUri
            ? () =>
                openInspector(
                  { type: 'files', workspaceUri: resolvedChatWsUri },
                  true,
                )
            : undefined
        }
      />
      <ModelSheet
        visible={activeSheet === 'model'}
        onDismiss={() => setActiveSheet(null)}
      />
      <WorkspacePickerSheet
        visible={activeSheet === 'workspacePicker'}
        onDismiss={() => setActiveSheet(null)}
        onNewWorkspace={() => setActiveSheet('newWorkspace')}
      />
      <NewWorkspaceSheet
        visible={activeSheet === 'newWorkspace'}
        onDismiss={() => setActiveSheet(null)}
        onCreated={(ws) => {
          const activeThreadId = useChatStore.getState().activeThreadId;
          const curRoute = navigationRef.isReady()
            ? navigationRef.getCurrentRoute()?.name
            : undefined;
          if (curRoute === 'Chat' && !activeThreadId) {
            startNewRunAndNavigate(ws.workspaceUri);
          }
        }}
      />
      <UsageSheet
        visible={activeSheet === 'usage'}
        onDismiss={() => setActiveSheet(null)}
      />
      <ToolRulesSheet
        visible={activeSheet === 'toolRules'}
        onDismiss={() => setActiveSheet(null)}
      />
    </View>
  );
}

function useResolvedChatWorkspaceUri(): string | null {
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const draftWorkspaceUri = useChatStore((s) => s.draftWorkspaceUri);
  const threads = useSessionStore((s) => s.threads);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const workspaces = useSessionStore((s) => s.workspaces);

  const activeThread = activeThreadId
    ? threads.find((t) => t.id === activeThreadId) ?? null
    : null;
  return (
    activeThread?.workspaceUri ??
    draftWorkspaceUri ??
    activeWorkspaceUri ??
    workspaces[0]?.workspaceUri ??
    null
  );
}

function HomeScreen({
  onOpenAccount,
  onNewWorkspace,
  onOpenThread,
  onStartNewRun,
}: {
  onOpenAccount: () => void;
  onNewWorkspace: () => void;
  onOpenThread: (threadId: string) => void;
  onStartNewRun: () => void;
}) {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList, 'Home'>>();
  const [activeTab, setActiveTab] = useState<HomeTab>('runs');
  const hasUpdate = useUpdateStore((s) => Boolean(s.manifest));

  // Hardware back from non-default tabs switches back to Runs first
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (activeTab !== 'runs') {
          setActiveTab('runs');
          return true;
        }
        return false;
      });
      return () => sub.remove();
    }, [activeTab]),
  );

  return (
    <OrchScaffold
      topBar={
        <HomeTopBar
          hasUpdate={hasUpdate}
          onOpenUpdates={() => useUpdateStore.getState().openSheet()}
          onOpenSearch={() => navigation.navigate('Search')}
          onOpenAccount={onOpenAccount}
        />
      }
      bottomBar={
        <OrchTabBar activeTab={activeTab} onSelectTab={setActiveTab} />
      }
    >
      <View style={activeTab === 'runs' ? styles.tabVisible : styles.tabHidden}>
        <RunsScreen
          onOpenThread={onOpenThread}
          onStartNewRun={onStartNewRun}
        />
      </View>
      <View
        style={activeTab === 'workspaces' ? styles.tabVisible : styles.tabHidden}
      >
        <WorkspacesScreen
          onOpenWorkspace={(ws: WorkspaceRefDto) =>
            navigation.navigate('Workspace', { workspaceUri: ws.workspaceUri })
          }
          onNewWorkspace={onNewWorkspace}
          onStartNewRun={onStartNewRun}
        />
      </View>
      <View
        style={activeTab === 'connectors' ? styles.tabVisible : styles.tabHidden}
      >
        <ConnectorsScreen onStartNewRun={onStartNewRun} />
      </View>
    </OrchScaffold>
  );
}

function ChatWithSupportingPane({
  dockedInspector,
  onCloseDocked,
  onOpenInspector,
  onMention,
  onBack,
  onNewChat,
  onOpenModelSheet,
  onOpenAttachSheet,
  onOpenWorkspacePicker,
  onOpenUsageSheet,
  onOpenToolRules,
}: {
  dockedInspector: InspectorTarget | null;
  onCloseDocked: () => void;
  onOpenInspector: (target: InspectorTarget) => void;
  onMention: (filePath: string) => void;
  onBack: () => void;
  onNewChat: (workspaceUri: string | null) => void;
  onOpenModelSheet: () => void;
  onOpenAttachSheet: () => void;
  onOpenWorkspacePicker: () => void;
  onOpenUsageSheet: () => void;
  onOpenToolRules: () => void;
}) {
  const { colors } = useOrchTheme();
  const resolvedChatWsUri = useResolvedChatWorkspaceUri();
  const showSnackbar = useSessionStore((s) => s.showSnackbar);

  return (
    <View style={styles.splitRow}>
      <View style={styles.primaryPane}>
        <ChatScreen
          onBack={onBack}
          onNewChat={() => onNewChat(resolvedChatWsUri)}
          onOpenFiles={(uri) =>
            onOpenInspector({ type: 'files', workspaceUri: uri })
          }
          onOpenTerminal={(uri) =>
            onOpenInspector({ type: 'terminal', workspaceUri: uri })
          }
          onOpenWorkPanel={(runId, blockId) =>
            onOpenInspector({ type: 'work', runId, blockId })
          }
          onOpenArtifact={(req) =>
            onOpenInspector({
              type: 'artifact',
              request: req,
              allowMention: Boolean(
                !req.localUri &&
                  req.workspaceUri &&
                  req.workspaceUri === resolvedChatWsUri,
              ),
            })
          }
          onOpenModelSheet={onOpenModelSheet}
          onOpenAttachSheet={onOpenAttachSheet}
          onOpenWorkspacePicker={onOpenWorkspacePicker}
          onOpenUsageSheet={onOpenUsageSheet}
          onOpenToolRules={onOpenToolRules}
        />
      </View>

      {dockedInspector ? (
        <View
          style={[
            styles.dockedPane,
            {
              width: OrchDimens.SupportingPaneWidth,
              backgroundColor: colors.surface,
              borderLeftColor: colors.outlineVariant,
            },
          ]}
        >
          <OrchTopBar
            title={inspectorTitleFor(dockedInspector)}
            backGlyph={Symbols.Close}
            onBack={onCloseDocked}
            backAccessibilityLabel="Close panel"
          />
          <InspectorBody
            target={dockedInspector}
            onOpenTarget={onOpenInspector}
            onMention={onMention}
            onSnackbar={showSnackbar}
          />
        </View>
      ) : null}
    </View>
  );
}

function InspectorScreen({
  target,
  onBack,
  onPushInspector,
  onMention,
}: {
  target: InspectorTarget;
  onBack: () => void;
  onPushInspector: (next: InspectorTarget) => void;
  onMention: (filePath: string) => void;
}) {
  const showSnackbar = useSessionStore((s) => s.showSnackbar);

  return (
    <OrchScaffold
      topBar={
        <OrchTopBar
          title={inspectorTitleFor(target)}
          onBack={onBack}
          backAccessibilityLabel="Back"
        />
      }
    >
      <InspectorBody
        target={target}
        onOpenTarget={onPushInspector}
        onMention={onMention}
        onSnackbar={showSnackbar}
      />
    </OrchScaffold>
  );
}

function InspectorBody({
  target,
  onOpenTarget,
  onMention,
  onSnackbar,
}: {
  target: InspectorTarget;
  onOpenTarget: (next: InspectorTarget) => void;
  onMention: (filePath: string) => void;
  onSnackbar: (msg: string) => void;
}) {
  const resolvedChatWsUri = useResolvedChatWorkspaceUri();

  if (target.type === 'files') {
    return (
      <FilesPanelContent
        workspaceUri={target.workspaceUri}
        onOpenArtifact={(req) =>
          onOpenTarget({
            type: 'artifact',
            request: req,
            allowMention: Boolean(
              resolvedChatWsUri && req.workspaceUri === resolvedChatWsUri,
            ),
          })
        }
      />
    );
  }
  if (target.type === 'terminal') {
    return <TerminalPanelContent workspaceUri={target.workspaceUri} />;
  }
  if (target.type === 'work') {
    return (
      <WorkPanelContent
        runId={target.runId}
        blockId={target.blockId}
        onOpenFile={(path, title) =>
          onOpenTarget({
            type: 'artifact',
            request: {
              path,
              title,
              workspaceUri: resolvedChatWsUri,
            },
            allowMention: Boolean(resolvedChatWsUri),
          })
        }
      />
    );
  }
  return (
    <ArtifactPanelContent
      request={target.request}
      allowMention={target.allowMention}
      onSnackbar={onSnackbar}
      onMentionPath={onMention}
    />
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  splitRow: {
    flex: 1,
    flexDirection: 'row',
  },
  primaryPane: {
    flex: 1,
  },
  dockedPane: {
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  tabVisible: {
    flex: 1,
  },
  tabHidden: {
    display: 'none',
  },
});
