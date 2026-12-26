import React, { useCallback, useEffect, useState } from 'react';
import { BackHandler, StyleSheet, View } from 'react-native';
import type { WorkspaceRefDto } from '@orch/api-client';
import { ArtifactPanelContent } from './components/ArtifactPanelContent';
import { OrchSnackbar } from './components/Feedback';
import { HomeTopBar, OrchTabBar, type HomeTab } from './components/HomeChrome';
import { OrchScaffold, OrchTopBar } from './components/ScreenLayout';
import { OrchFullWindow } from './components/SheetLayout';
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
import { useAppStore } from './data/appStore';
import type { ArtifactRequest } from './data/artifactLoader';
import type { WorkedBlockDto } from './data/chatRows';
import { useUpdateStore } from './data/updateStore';
import { OrchNative } from './native/OrchNative';
import { ChatScreen } from './screens/ChatScreen';
import { ConnectorsScreen } from './screens/ConnectorsScreen';
import { RunsScreen } from './screens/RunsScreen';
import { SearchScreen } from './screens/SearchScreen';
import { WorkspaceScreen } from './screens/WorkspaceScreen';
import { WorkspacesScreen } from './screens/WorkspacesScreen';
import { OrchDimens, useOrchAdaptiveInfo, useOrchTheme } from './theme/theme';

type Route =
  | { name: 'home'; tab: HomeTab }
  | { name: 'chat' }
  | { name: 'search' }
  | { name: 'workspace'; workspaceUri: string };

type InspectorState =
  | { type: 'files'; workspaceUri: string }
  | { type: 'terminal'; workspaceUri: string }
  | { type: 'work'; block: WorkedBlockDto }
  | { type: 'artifact'; request: ArtifactRequest };

type SheetState =
  | 'account'
  | 'attach'
  | 'model'
  | 'workspacePicker'
  | 'newWorkspace'
  | 'usage'
  | 'toolRules'
  | null;

export function OrchApp() {
  const { colors } = useOrchTheme();
  const { expanded } = useOrchAdaptiveInfo();
  const {
    workspaces,
    activeWorkspaceUri,
    draftWorkspaceUri,
    activeThreadId,
    threads,
    promptText,
    snackbarMessage,
    setPromptText,
    openThread,
    startNewChat,
    showSnackbar,
    clearSnackbar,
  } = useAppStore();
  const { manifest } = useUpdateStore();

  const [navStack, setNavStack] = useState<Route[]>([
    { name: 'home', tab: 'runs' },
  ]);
  const [inspector, setInspector] = useState<InspectorState | null>(null);
  const [inspectorHistory, setInspectorHistory] = useState<InspectorState[]>([]);
  const [activeSheet, setActiveSheet] = useState<SheetState>(null);

  const currentRoute = navStack[navStack.length - 1] ?? {
    name: 'home' as const,
    tab: 'runs' as HomeTab,
  };

  const pushRoute = useCallback((route: Route) => {
    setNavStack((prev) => [...prev, route]);
  }, []);

  const popRoute = useCallback(() => {
    setNavStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, []);

  const openInspector = useCallback(
    (next: InspectorState) => {
      if (inspector) {
        setInspectorHistory((h) => [...h, inspector]);
      }
      setInspector(next);
    },
    [inspector],
  );

  const closeInspector = useCallback(() => {
    if (inspectorHistory.length > 0) {
      const prev = inspectorHistory[inspectorHistory.length - 1]!;
      setInspectorHistory((h) => h.slice(0, -1));
      setInspector(prev);
    } else {
      setInspector(null);
    }
  }, [inspectorHistory]);

  const handleOpenThread = useCallback(
    (threadId: string) => {
      void openThread(threadId);
      setInspector(null);
      setInspectorHistory([]);
      setNavStack((prev) => {
        const top = prev[prev.length - 1];
        if (top?.name === 'chat') return prev;
        return [...prev, { name: 'chat' }];
      });
    },
    [openThread],
  );

  const handleStartNewRun = useCallback(
    (workspaceUri?: string | null) => {
      startNewChat(workspaceUri);
      setInspector(null);
      setInspectorHistory([]);
      setNavStack((prev) => {
        const top = prev[prev.length - 1];
        if (top?.name === 'chat') return prev;
        return [...prev, { name: 'chat' }];
      });
    },
    [startNewChat],
  );

  // Notification tap routing
  useEffect(() => {
    const initialThread = OrchNative.getInitialThreadId();
    if (initialThread) {
      handleOpenThread(initialThread);
    }
    const sub = OrchNative.addListener('onOpenThread', ({ threadId }) => {
      if (threadId) handleOpenThread(threadId);
    });
    return () => sub.remove();
  }, [handleOpenThread]);

  // Android hardware back handler
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (activeSheet) {
        setActiveSheet(null);
        return true;
      }
      if (inspector) {
        closeInspector();
        return true;
      }
      if (navStack.length > 1) {
        popRoute();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [activeSheet, inspector, navStack.length, closeInspector, popRoute]);

  const activeThread = activeThreadId
    ? threads.find((t) => t.id === activeThreadId) ?? null
    : null;
  const resolvedChatWsUri =
    activeThread?.workspaceUri ??
    draftWorkspaceUri ??
    activeWorkspaceUri ??
    workspaces[0]?.workspaceUri ??
    null;

  const inspectorTitle =
    inspector?.type === 'files'
      ? 'Files'
      : inspector?.type === 'terminal'
        ? 'Terminal'
        : inspector?.type === 'work'
          ? 'Activity'
          : inspector?.type === 'artifact'
            ? inspector.request.title || 'File'
            : '';

  const renderInspectorBody = () => {
    if (!inspector) return null;
    if (inspector.type === 'files') {
      return (
        <FilesPanelContent
          workspaceUri={inspector.workspaceUri}
          onOpenArtifact={(req) =>
            openInspector({
              type: 'artifact',
              request: req,
            })
          }
        />
      );
    }
    if (inspector.type === 'terminal') {
      return <TerminalPanelContent workspaceUri={inspector.workspaceUri} />;
    }
    if (inspector.type === 'work') {
      return (
        <WorkPanelContent
          block={inspector.block}
          onOpenFile={(path, title) =>
            openInspector({
              type: 'artifact',
              request: {
                path,
                title,
                workspaceUri: resolvedChatWsUri,
              },
            })
          }
        />
      );
    }
    return (
      <ArtifactPanelContent
        request={inspector.request}
        activeWorkspaceUri={resolvedChatWsUri}
        onSnackbar={showSnackbar}
        onMentionPath={(filePath) => {
          const prefix = promptText.trimEnd();
          const next = prefix ? `${prefix} @${filePath} ` : `@${filePath} `;
          setPromptText(next);
          setInspector(null);
          setInspectorHistory([]);
        }}
      />
    );
  };

  const renderPrimary = () => {
    if (currentRoute.name === 'search') {
      return (
        <SearchScreen
          onBack={popRoute}
          onOpenThread={handleOpenThread}
        />
      );
    }

    if (currentRoute.name === 'workspace') {
      const ws = workspaces.find(
        (w) => w.workspaceUri === currentRoute.workspaceUri,
      );
      if (!ws) {
        return (
          <OrchScaffold topBar={<OrchTopBar title="Workspace" onBack={popRoute} />}>
            <View />
          </OrchScaffold>
        );
      }
      return (
        <WorkspaceScreen
          workspace={ws}
          onBack={popRoute}
          onNewRun={(uri) => handleStartNewRun(uri)}
          onOpenThread={handleOpenThread}
          onOpenFiles={(uri) => openInspector({ type: 'files', workspaceUri: uri })}
          onOpenTerminal={(uri) =>
            openInspector({ type: 'terminal', workspaceUri: uri })
          }
        />
      );
    }

    if (currentRoute.name === 'chat') {
      return (
        <ChatScreen
          onBack={popRoute}
          onNewChat={() => handleStartNewRun(resolvedChatWsUri)}
          onOpenFiles={(uri) => openInspector({ type: 'files', workspaceUri: uri })}
          onOpenTerminal={(uri) =>
            openInspector({ type: 'terminal', workspaceUri: uri })
          }
          onOpenWorkPanel={(block) => openInspector({ type: 'work', block })}
          onOpenArtifact={(req) => openInspector({ type: 'artifact', request: req })}
          onOpenModelSheet={() => setActiveSheet('model')}
          onOpenAttachSheet={() => setActiveSheet('attach')}
          onOpenWorkspacePicker={() => setActiveSheet('workspacePicker')}
          onOpenUsageSheet={() => setActiveSheet('usage')}
          onOpenToolRules={() => setActiveSheet('toolRules')}
        />
      );
    }

    const activeTab = currentRoute.tab;
    return (
      <OrchScaffold
        topBar={
          <HomeTopBar
            hasUpdate={Boolean(manifest)}
            onOpenUpdates={() => useUpdateStore.getState().openSheet()}
            onOpenSearch={() => pushRoute({ name: 'search' })}
            onOpenAccount={() => setActiveSheet('account')}
          />
        }
        bottomBar={
          <OrchTabBar
            activeTab={activeTab}
            onSelectTab={(nextTab) =>
              setNavStack([{ name: 'home', tab: nextTab }])
            }
          />
        }
      >
        {activeTab === 'runs' ? (
          <RunsScreen
            onOpenThread={handleOpenThread}
            onStartNewRun={() => handleStartNewRun()}
          />
        ) : activeTab === 'workspaces' ? (
          <WorkspacesScreen
            onOpenWorkspace={(ws: WorkspaceRefDto) =>
              pushRoute({ name: 'workspace', workspaceUri: ws.workspaceUri })
            }
            onNewWorkspace={() => setActiveSheet('newWorkspace')}
            onStartNewRun={() => handleStartNewRun()}
          />
        ) : (
          <ConnectorsScreen onStartNewRun={() => handleStartNewRun()} />
        )}
      </OrchScaffold>
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <View style={styles.splitRow}>
        <View style={styles.primaryPane}>{renderPrimary()}</View>

        {expanded && inspector ? (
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
              title={inspectorTitle}
              navigationIcon={undefined}
              onBack={closeInspector}
              backAccessibilityLabel="Close panel"
            />
            {renderInspectorBody()}
          </View>
        ) : null}
      </View>

      {!expanded && inspector ? (
        <OrchFullWindow visible onDismiss={closeInspector}>
          <OrchScaffold
            topBar={
              <OrchTopBar
                title={inspectorTitle}
                onBack={closeInspector}
                backAccessibilityLabel="Close"
              />
            }
          >
            {renderInspectorBody()}
          </OrchScaffold>
        </OrchFullWindow>
      ) : null}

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
            ? () => openInspector({ type: 'files', workspaceUri: resolvedChatWsUri })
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
          if (currentRoute.name === 'chat' && !activeThreadId) {
            handleStartNewRun(ws.workspaceUri);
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

      <OrchSnackbar
        message={snackbarMessage}
        visible={Boolean(snackbarMessage)}
        onDismiss={clearSnackbar}
      />
    </View>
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
});
