import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Menu } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  OrchActionChip,
  OrchIconButton,
  OrchIconGroup,
  OrchIconGroupItem,
} from '../components/Actions';
import { OrchEmptyState, OrchNotice } from '../components/Feedback';
import { OrchCenteredLoader } from '../components/Progress';
import { OrchScaffold, OrchTopBar } from '../components/ScreenLayout';
import { Composer } from '../components/chat/Composer';
import { InteractionDock } from '../components/chat/InteractionDock';
import { ChatRowRenderer } from '../components/chat/MessageRows';
import { StatusDock } from '../components/chat/StatusDock';
import { rowsOfTimeline, type ChatRow } from '../data/chatRows';
import { useChatStore } from '../data/chatStore';
import { useDictationStore } from '../data/dictationStore';
import { useSessionStore } from '../data/sessionStore';
import { useWorkspaceFilesStore } from '../data/workspaceFilesStore';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { workspaceDisplayName } from '../utils/workspaceDisplay';

const SCROLL_BOTTOM_THRESHOLD = 48;
const EMPTY_INDEXED_PATHS: string[] = [];

export function ChatScreen({
  onBack,
  onNewChat,
  onOpenFiles,
  onOpenTerminal,
  onOpenWorkPanel,
  onOpenArtifact,
  onOpenModelSheet,
  onOpenAttachSheet,
  onOpenWorkspacePicker,
  onOpenUsageSheet,
  onOpenToolRules,
}: {
  onBack?: () => void;
  onNewChat: () => void;
  onOpenFiles: (workspaceUri: string) => void;
  onOpenTerminal: (workspaceUri: string) => void;
  onOpenWorkPanel: (runId: string, blockId: string) => void;
  onOpenArtifact: (req: {
    path: string;
    title?: string;
    workspaceUri?: string | null;
    localUri?: string | null;
    mime?: string | null;
  }) => void;
  onOpenModelSheet: () => void;
  onOpenAttachSheet: () => void;
  onOpenWorkspacePicker: () => void;
  onOpenUsageSheet: () => void;
  onOpenToolRules: () => void;
}) {
  const { colors } = useOrchTheme();
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<ChatRow>>(null);
  const pinnedToBottomRef = useRef(true);
  const prevRowCountRef = useRef(0);
  const [menuVisible, setMenuVisible] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);

  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const activeThreadLoading = useChatStore((s) => s.activeThreadLoading);
  const activeThreadError = useChatStore((s) => s.activeThreadError);
  const runError = useChatStore((s) => s.runError);
  const draftWorkspaceUri = useChatStore((s) => s.draftWorkspaceUri);
  const draftModelId = useChatStore((s) => s.draftModelId);
  const timelineBlocks = useChatStore((s) => s.timeline.blocks);
  const activeRun = useChatStore((s) => s.timeline.activeRun);
  const pendingInteractions = useChatStore((s) => s.timeline.pendingInteractions);
  const taskStatus = useChatStore((s) => s.timeline.taskStatus);
  const promptText = useChatStore((s) => s.promptText);
  const attachments = useChatStore((s) => s.attachments);
  const sendingPrompt = useChatStore((s) => s.sendingPrompt);
  const respondingInteractionId = useChatStore((s) => s.respondingInteractionId);
  const setPromptText = useChatStore((s) => s.setPromptText);
  const removeAttachment = useChatStore((s) => s.removeAttachment);
  const sendPrompt = useChatStore((s) => s.sendPrompt);
  const cancelActiveRun = useChatStore((s) => s.cancelActiveRun);
  const respondInteraction = useChatStore((s) => s.respondInteraction);

  const defaultModelId = useSessionStore((s) => s.defaultModelId);
  const activeWorkspaceUri = useSessionStore((s) => s.activeWorkspaceUri);
  const threads = useSessionStore((s) => s.threads);
  const workspaces = useSessionStore((s) => s.workspaces);
  const models = useSessionStore((s) => s.models);

  const activeThread = useMemo(
    () =>
      activeThreadId
        ? threads.find((t) => t.id === activeThreadId) ?? null
        : null,
    [activeThreadId, threads],
  );

  const resolvedWorkspaceUri =
    activeThread?.workspaceUri ??
    draftWorkspaceUri ??
    activeWorkspaceUri ??
    workspaces[0]?.workspaceUri ??
    null;

  const activeWorkspace = useMemo(
    () =>
      workspaces.find((w) => w.workspaceUri === resolvedWorkspaceUri) ?? null,
    [workspaces, resolvedWorkspaceUri],
  );

  const resolvedModelId =
    activeThread?.modelId ?? draftModelId ?? defaultModelId;
  const activeModel = useMemo(
    () => models.find((m) => m.id === resolvedModelId) ?? null,
    [models, resolvedModelId],
  );

  const indexedPaths = useWorkspaceFilesStore((s) =>
    resolvedWorkspaceUri
      ? s.indexedPaths[resolvedWorkspaceUri] ?? EMPTY_INDEXED_PATHS
      : EMPTY_INDEXED_PATHS,
  );

  const running =
    activeRun != null &&
    (activeRun.status === 'running' ||
      activeRun.status === 'waiting_interaction');

  const rows = useMemo(
    () => rowsOfTimeline(timelineBlocks, activeRun?.id ?? null, running),
    [timelineBlocks, activeRun?.id, running],
  );

  useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', () => {
      setKeyboardOpen(true);
      if (pinnedToBottomRef.current) {
        requestAnimationFrame(() => {
          listRef.current?.scrollToEnd({ animated: false });
        });
      }
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardOpen(false);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Reset pin when switching threads
  useEffect(() => {
    pinnedToBottomRef.current = true;
    prevRowCountRef.current = 0;
    setShowJumpToBottom(false);
  }, [activeThreadId]);

  const scrollToBottom = useCallback((animated: boolean) => {
    pinnedToBottomRef.current = true;
    setShowJumpToBottom(false);
    listRef.current?.scrollToEnd({ animated });
  }, []);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      const distFromBottom =
        contentSize.height - (contentOffset.y + layoutMeasurement.height);
      const atBottom = distFromBottom <= SCROLL_BOTTOM_THRESHOLD;
      pinnedToBottomRef.current = atBottom;
      setShowJumpToBottom(!atBottom && rows.length > 0);
    },
    [rows.length],
  );

  const handleContentSizeChange = useCallback(() => {
    if (!pinnedToBottomRef.current || rows.length === 0) return;
    const isInitialFill = prevRowCountRef.current === 0;
    prevRowCountRef.current = rows.length;
    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: !isInitialFill });
    });
  }, [rows.length]);

  const handleInsertMention = useCallback(
    (filePath: string) => {
      const next = useChatStore
        .getState()
        .promptText.replace(/(^|\s)@([^\s@]*)$/, `$1@${filePath} `);
      setPromptText(next);
    },
    [setPromptText],
  );

  const handleToggleDictation = useCallback(() => {
    const dic = useDictationStore.getState();
    if (dic.dictating || dic.connecting) {
      void dic.stop();
    } else {
      void dic.start({
        getText: () => useChatStore.getState().promptText,
        setText: (next) => useChatStore.getState().setPromptText(next),
      });
    }
  }, []);

  const handleOpenWorkspaceFile = useCallback(
    (fullPath: string, fileTitle: string) => {
      onOpenArtifact({
        path: fullPath,
        title: fileTitle,
        workspaceUri: resolvedWorkspaceUri,
      });
    },
    [onOpenArtifact, resolvedWorkspaceUri],
  );

  const handleOpenUserAttachment = useCallback(
    (att: { name: string; mime: string; dataUrl: string }) => {
      onOpenArtifact({
        path: att.name,
        title: att.name,
        localUri: att.dataUrl,
        mime: att.mime,
      });
    },
    [onOpenArtifact],
  );

  const title = activeThread?.title || 'New run';
  const subtitle = activeWorkspace
    ? workspaceDisplayName(activeWorkspace)
    : 'No workspace';
  const displayError = activeThreadError || runError;

  return (
    <OrchScaffold
      topBar={
        <OrchTopBar
          title={title}
          subtitle={subtitle}
          onBack={onBack}
          actions={
            <View style={styles.topActions}>
              {resolvedWorkspaceUri ? (
                <OrchIconGroup>
                  <OrchIconGroupItem
                    glyph={Symbols.FolderOpen}
                    accessibilityLabel="Workspace files"
                    onPress={() => onOpenFiles(resolvedWorkspaceUri)}
                  />
                  <OrchIconGroupItem
                    glyph={Symbols.Terminal}
                    accessibilityLabel="Sandbox terminal"
                    onPress={() => onOpenTerminal(resolvedWorkspaceUri)}
                  />
                </OrchIconGroup>
              ) : null}

              <Menu
                visible={menuVisible}
                onDismiss={() => setMenuVisible(false)}
                anchor={
                  <OrchIconButton
                    glyph={Symbols.MoreHoriz}
                    accessibilityLabel="More options"
                    onPress={() => setMenuVisible(true)}
                  />
                }
              >
                <Menu.Item
                  title="New run"
                  leadingIcon={() => (
                    <Symbol glyph={Symbols.Add} size={18} color={colors.onSurface} />
                  )}
                  onPress={() => {
                    setMenuVisible(false);
                    onNewChat();
                  }}
                />
                <Menu.Item
                  title="Usage & budget"
                  leadingIcon={() => (
                    <Symbol glyph={Symbols.Memory} size={18} color={colors.onSurface} />
                  )}
                  onPress={() => {
                    setMenuVisible(false);
                    onOpenUsageSheet();
                  }}
                />
                <Menu.Item
                  title="Tool approval rules"
                  leadingIcon={() => (
                    <Symbol glyph={Symbols.Shield} size={18} color={colors.onSurface} />
                  )}
                  onPress={() => {
                    setMenuVisible(false);
                    onOpenToolRules();
                  }}
                />
              </Menu>
            </View>
          }
        />
      }
    >
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'padding'}
        keyboardVerticalOffset={0}
      >
        <View style={styles.centerColumn}>
          {activeThreadLoading && rows.length === 0 ? (
            <OrchCenteredLoader />
          ) : (
            <FlatList
              ref={listRef}
              data={rows}
              keyExtractor={(item) => item.key}
              keyboardShouldPersistTaps="handled"
              onScroll={handleScroll}
              scrollEventThrottle={64}
              onContentSizeChange={handleContentSizeChange}
              renderItem={({ item }) => (
                <ChatRowRenderer
                  row={item}
                  onOpenWorkPanel={onOpenWorkPanel}
                  onOpenWorkspaceFile={handleOpenWorkspaceFile}
                  onOpenUserAttachment={handleOpenUserAttachment}
                />
              )}
              ListEmptyComponent={
                <View style={styles.emptyWrap}>
                  <OrchEmptyState
                    glyph={Symbols.Terminal}
                    title="What should we build?"
                    subtitle={
                      activeWorkspace
                        ? `Running inside ${workspaceDisplayName(activeWorkspace)}.`
                        : 'Select a workspace below to inspect, edit, or test code.'
                    }
                  />
                  {!activeThreadId && workspaces.length > 0 ? (
                    <View style={styles.wsPickerRow}>
                      <OrchActionChip
                        label={
                          activeWorkspace
                            ? workspaceDisplayName(activeWorkspace)
                            : 'Select workspace'
                        }
                        glyph={Symbols.FolderOpen}
                        onPress={onOpenWorkspacePicker}
                      />
                    </View>
                  ) : null}
                </View>
              }
              contentContainerStyle={
                rows.length === 0 ? styles.emptyContainer : styles.listContent
              }
            />
          )}

          {showJumpToBottom ? (
            <View style={styles.jumpBtnWrap}>
              <OrchIconButton
                glyph={Symbols.ArrowDownward}
                variant="tonal"
                size="small"
                accessibilityLabel="Scroll to bottom"
                onPress={() => scrollToBottom(true)}
              />
            </View>
          ) : null}
        </View>

        {displayError ? (
          <View style={styles.errorWrap}>
            <OrchNotice message={displayError} tone="error" />
          </View>
        ) : null}

        <InteractionDock
          interactions={pendingInteractions}
          workspaceLabel={activeWorkspace ? workspaceDisplayName(activeWorkspace) : ''}
          respondingId={respondingInteractionId}
          onRespond={respondInteraction}
        />

        <StatusDock status={taskStatus} />

        <View
          style={{
            paddingBottom: keyboardOpen ? 4 : Math.max(4, insets.bottom),
          }}
        >
          <Composer
            text={promptText}
            onChangeText={setPromptText}
            attachments={attachments}
            onRemoveAttachment={removeAttachment}
            onOpenAttachSheet={onOpenAttachSheet}
            onSend={() => void sendPrompt()}
            onStopRun={() => void cancelActiveRun()}
            onOpenModelSheet={onOpenModelSheet}
            modelLabel={activeModel?.name ?? resolvedModelId}
            running={running}
            sending={sendingPrompt}
            onToggleDictation={handleToggleDictation}
            indexedFilePaths={indexedPaths}
            onInsertMention={handleInsertMention}
          />
        </View>
      </KeyboardAvoidingView>
    </OrchScaffold>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  centerColumn: {
    flex: 1,
    width: '100%',
    maxWidth: OrchDimens.ContentMaxWidth,
    alignSelf: 'center',
  },
  listContent: {
    paddingTop: 8,
    paddingBottom: 12,
  },
  emptyContainer: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  wsPickerRow: {
    marginTop: 8,
  },
  jumpBtnWrap: {
    position: 'absolute',
    right: 14,
    bottom: 10,
  },
  errorWrap: {
    paddingHorizontal: OrchDimens.DockGutter,
    paddingBottom: 6,
    maxWidth: OrchDimens.DockMaxWidth,
    width: '100%',
    alignSelf: 'center',
  },
});
