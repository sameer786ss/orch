import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import {
  useIsFocused,
  useNavigation,
  useRoute,
  type RouteProp,
} from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useKeyboardHandler } from 'react-native-keyboard-controller';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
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
import {
  InspectorPanelBody,
  inspectorHeaderMeta,
} from './InspectorScreen';
import { rowsOfTimeline, type ChatRow } from '../data/chatRows';
import { useChatStore } from '../data/chatStore';
import { useDictationStore } from '../data/dictationStore';
import {
  useActiveChatModel,
  useActiveThread,
  useResolvedChatWorkspace,
  useResolvedChatWorkspaceUri,
} from '../data/selectors';
import { useSessionStore } from '../data/sessionStore';
import { useWorkspaceFilesStore } from '../data/workspaceFilesStore';
import { Symbol, Symbols } from '../icons/Symbols';
import type { InspectorTarget, RootStackParamList } from '../navigation/types';
import { TerminalBackground, TerminalForeground } from '../theme/colors';
import {
  OrchDimens,
  OrchShapes,
  useOrchAdaptiveInfo,
  useOrchTheme,
} from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { workspaceDisplayName } from '../utils/workspaceDisplay';

const SCROLL_BOTTOM_THRESHOLD = 48;
const EMPTY_INDEXED_PATHS: string[] = [];

export function ChatScreen() {
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'Chat'>>();
  const isFocused = useIsFocused();
  const { colors } = useOrchTheme();
  const { expanded } = useOrchAdaptiveInfo();
  const insets = useSafeAreaInsets();

  const listRef = useRef<FlashListRef<ChatRow>>(null);
  const pinnedToBottomRef = useRef(true);
  const userDraggingRef = useRef(false);
  const appliedParamsRef = useRef<string | null>(null);

  const [menuVisible, setMenuVisible] = useState(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [dockedStack, setDockedStack] = useState<InspectorTarget[]>([]);

  const focusedSv = useSharedValue(isFocused);
  const kbHeightSv = useSharedValue(0);

  useEffect(() => {
    focusedSv.value = isFocused;
  }, [isFocused, focusedSv]);

  useKeyboardHandler(
    {
      onStart: (e) => {
        'worklet';
        if (focusedSv.value) {
          kbHeightSv.value = e.height;
        }
      },
      onMove: (e) => {
        'worklet';
        if (focusedSv.value) {
          kbHeightSv.value = e.height;
        }
      },
      onEnd: (e) => {
        'worklet';
        if (focusedSv.value) {
          kbHeightSv.value = e.height;
        }
      },
    },
    [],
  );

  const composerImeStyle = useAnimatedStyle(() => ({
    paddingBottom: Math.max(insets.bottom + 4, kbHeightSv.value + 4),
  }));

  const conversationKey = useChatStore((s) => s.conversationKey);
  const activeThreadId = useChatStore((s) => s.activeThreadId);
  const activeThreadLoading = useChatStore((s) => s.activeThreadLoading);
  const activeThreadError = useChatStore((s) => s.activeThreadError);
  const runError = useChatStore((s) => s.runError);
  const pendingSend = useChatStore((s) => s.pendingSend);
  const timelineBlocks = useChatStore((s) => s.timeline.blocks);
  const activeRun = useChatStore((s) => s.timeline.activeRun);
  const pendingInteractions = useChatStore(
    (s) => s.timeline.pendingInteractions,
  );
  const taskStatus = useChatStore((s) => s.timeline.taskStatus);
  const promptText = useChatStore((s) => s.promptText);
  const attachments = useChatStore((s) => s.attachments);
  const sendingPrompt = useChatStore((s) => s.sendingPrompt);
  const respondingInteractionId = useChatStore(
    (s) => s.respondingInteractionId,
  );
  const respondingDecision = useChatStore((s) => s.respondingDecision);

  const openThread = useChatStore((s) => s.openThread);
  const startNewChat = useChatStore((s) => s.startNewChat);
  const setPromptText = useChatStore((s) => s.setPromptText);
  const removeAttachment = useChatStore((s) => s.removeAttachment);
  const sendPrompt = useChatStore((s) => s.sendPrompt);
  const cancelActiveRun = useChatStore((s) => s.cancelActiveRun);
  const respondInteraction = useChatStore((s) => s.respondInteraction);

  const workspaces = useSessionStore((s) => s.workspaces);
  const activeThread = useActiveThread();
  const resolvedWorkspaceUri = useResolvedChatWorkspaceUri();
  const activeWorkspace = useResolvedChatWorkspace();
  const {
    modelId: resolvedModelId,
    model: activeModel,
    thinkingLevel,
  } = useActiveChatModel();

  const indexedPaths = useWorkspaceFilesStore((s) =>
    resolvedWorkspaceUri
      ? s.indexedPaths[resolvedWorkspaceUri] ?? EMPTY_INDEXED_PATHS
      : EMPTY_INDEXED_PATHS,
  );

  // Sync incoming navigation params only when route params actually change
  const paramThreadId = route.params?.threadId;
  const paramWorkspaceUri = route.params?.workspaceUri;
  useEffect(() => {
    const key = `${paramThreadId ?? ''}::${paramWorkspaceUri ?? ''}`;
    if (appliedParamsRef.current === key) return;
    appliedParamsRef.current = key;
    if (paramThreadId) {
      if (useChatStore.getState().activeThreadId !== paramThreadId) {
        void openThread(paramThreadId);
      }
    } else if (paramWorkspaceUri !== undefined) {
      startNewChat(paramWorkspaceUri);
    }
  }, [paramThreadId, paramWorkspaceUri, openThread, startNewChat]);

  useEffect(() => {
    if (resolvedWorkspaceUri && indexedPaths.length === 0) {
      void useWorkspaceFilesStore
        .getState()
        .loadWorkspaceIndex(resolvedWorkspaceUri);
    }
  }, [resolvedWorkspaceUri, indexedPaths.length]);

  const dockedTarget = dockedStack[dockedStack.length - 1] ?? null;

  // Hand docked inspector over to stack screen cleanly if device folds to compact
  useEffect(() => {
    if (!expanded && dockedTarget) {
      setDockedStack([]);
      navigation.navigate('Inspector', { target: dockedTarget });
    }
  }, [expanded, dockedTarget, navigation]);

  const running =
    activeRun != null &&
    (activeRun.status === 'running' ||
      activeRun.status === 'waiting_interaction');

  const rows = useMemo(
    () => rowsOfTimeline(timelineBlocks, activeRun?.id ?? null, running, pendingSend),
    [timelineBlocks, activeRun?.id, running, pendingSend],
  );

  useEffect(() => {
    pinnedToBottomRef.current = true;
    userDraggingRef.current = false;
    setShowJumpToBottom(false);
    setMenuVisible(false);
    setDockedStack([]);
  }, [activeThreadId, conversationKey]);

  // Follow bottom smoothly once after keyboard opens when already pinned
  useEffect(() => {
    const sub = Keyboard.addListener('keyboardDidShow', () => {
      if (isFocused && pinnedToBottomRef.current && rows.length > 0) {
        requestAnimationFrame(() => {
          listRef.current?.scrollToEnd({ animated: false });
        });
      }
    });
    return () => sub.remove();
  }, [isFocused, rows.length]);

  // Keep bottom anchored during new rows / optimistic send when pinned (never animated per token)
  const lastRow = rows[rows.length - 1];
  const tailSignature =
    lastRow == null
      ? ''
      : lastRow.type === 'bot'
        ? `bot:${lastRow.key}:${lastRow.text.length}`
        : `${lastRow.type}:${lastRow.key}`;

  useEffect(() => {
    if (!pinnedToBottomRef.current || userDraggingRef.current || rows.length === 0) {
      return;
    }
    const raf = requestAnimationFrame(() => {
      if (pinnedToBottomRef.current && !userDraggingRef.current) {
        listRef.current?.scrollToEnd({ animated: false });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [rows.length, tailSignature]);

  const scrollToBottom = useCallback((animated: boolean) => {
    pinnedToBottomRef.current = true;
    userDraggingRef.current = false;
    setShowJumpToBottom(false);
    listRef.current?.scrollToEnd({ animated });
  }, []);

  const updateScrollPinned = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>, forceCheck: boolean) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      const distFromBottom =
        contentSize.height - (contentOffset.y + layoutMeasurement.height);
      const atBottom = distFromBottom <= SCROLL_BOTTOM_THRESHOLD;
      if (atBottom) {
        pinnedToBottomRef.current = true;
      } else if (userDraggingRef.current || forceCheck) {
        pinnedToBottomRef.current = false;
      }
      const nextJump = !pinnedToBottomRef.current && rows.length > 0;
      setShowJumpToBottom((prev) => (prev === nextJump ? prev : nextJump));
    },
    [rows.length],
  );

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      updateScrollPinned(e, false);
    },
    [updateScrollPinned],
  );

  const handleScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      updateScrollPinned(e, true);
      userDraggingRef.current = false;
    },
    [updateScrollPinned],
  );

  const openInspectorTarget = useCallback(
    (target: InspectorTarget, pushOnDocked = false) => {
      if (expanded) {
        setDockedStack((prev) =>
          pushOnDocked ? [...prev, target] : [target],
        );
      } else {
        navigation.navigate('Inspector', { target });
      }
    },
    [expanded, navigation],
  );

  const handleInsertMention = useCallback(
    (filePath: string, range: { start: number; end: number }) => {
      const current = useChatStore.getState().promptText;
      const safeStart = Math.max(0, Math.min(current.length, range.start));
      const safeEnd = Math.max(safeStart, Math.min(current.length, range.end));
      const next = `${current.slice(0, safeStart)}@${filePath} ${current.slice(safeEnd)}`;
      setPromptText(next);
    },
    [setPromptText],
  );

  const handleInsertMentionFromArtifact = useCallback(
    (filePath: string) => {
      const current = useChatStore.getState().promptText;
      const sep =
        current && !current.endsWith(' ') && !current.endsWith('\n') ? ' ' : '';
      setPromptText(`${current}${sep}@${filePath} `);
      if (expanded) {
        setDockedStack([]);
      }
    },
    [expanded, setPromptText],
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

  const handleOpenWorkPanel = useCallback(
    (runId: string, blockId: string) => {
      openInspectorTarget({
        type: 'work',
        runId,
        blockId,
        threadId: activeThreadId,
      });
    },
    [activeThreadId, openInspectorTarget],
  );

  const handleOpenWorkspaceFile = useCallback(
    (fullPath: string, fileTitle: string) => {
      openInspectorTarget({
        type: 'artifact',
        request: {
          path: fullPath,
          title: fileTitle,
          workspaceUri: resolvedWorkspaceUri,
        },
        allowMention: true,
      });
    },
    [openInspectorTarget, resolvedWorkspaceUri],
  );

  const handleOpenUserAttachment = useCallback(
    (att: { name: string; mime: string; dataUrl: string }) => {
      openInspectorTarget({
        type: 'artifact',
        request: {
          path: att.name,
          title: att.name,
          localUri: att.dataUrl,
          mime: att.mime,
        },
      });
    },
    [openInspectorTarget],
  );

  const renderRow = useCallback(
    ({ item }: { item: ChatRow }) => (
      <ChatRowRenderer
        row={item}
        workspaceUri={resolvedWorkspaceUri}
        onOpenWorkPanel={handleOpenWorkPanel}
        onOpenWorkspaceFile={handleOpenWorkspaceFile}
        onOpenUserAttachment={handleOpenUserAttachment}
      />
    ),
    [
      resolvedWorkspaceUri,
      handleOpenWorkPanel,
      handleOpenWorkspaceFile,
      handleOpenUserAttachment,
    ],
  );

  const title = activeThread?.title || 'New run';
  const subtitle = activeWorkspace
    ? workspaceDisplayName(activeWorkspace)
    : 'No workspace';
  const thinkingLabel =
    thinkingLevel !== 'medium'
      ? thinkingLevel.charAt(0).toUpperCase() + thinkingLevel.slice(1)
      : undefined;

  const dockedMeta = dockedTarget
    ? inspectorHeaderMeta(
        dockedTarget,
        activeWorkspace ? workspaceDisplayName(activeWorkspace) : undefined,
      )
    : null;
  const dockedTerminal = dockedTarget?.type === 'terminal';

  return (
    <OrchScaffold
      topBar={
        <OrchTopBar
          title={title}
          subtitle={subtitle}
          onBack={() => navigation.goBack()}
          actions={
            <View style={styles.topActions}>
              {resolvedWorkspaceUri ? (
                <OrchIconGroup>
                  <OrchIconGroupItem
                    glyph={Symbols.FolderOpen}
                    active={dockedTarget?.type === 'files'}
                    accessibilityLabel="Workspace files"
                    onPress={() =>
                      openInspectorTarget({
                        type: 'files',
                        workspaceUri: resolvedWorkspaceUri,
                      })
                    }
                  />
                  <OrchIconGroupItem
                    glyph={Symbols.Terminal}
                    active={dockedTarget?.type === 'terminal'}
                    accessibilityLabel="Sandbox terminal"
                    onPress={() =>
                      openInspectorTarget({
                        type: 'terminal',
                        workspaceUri: resolvedWorkspaceUri,
                      })
                    }
                  />
                </OrchIconGroup>
              ) : null}

              <OrchIconButton
                glyph={Symbols.MoreHoriz}
                accessibilityLabel="More options"
                onPress={() => setMenuVisible(true)}
              />
            </View>
          }
        />
      }
    >
      <View style={styles.splitRow}>
        <Animated.View style={[styles.flex, composerImeStyle]}>
          <View style={styles.centerColumn}>
            {activeThreadLoading && rows.length === 0 ? (
              <OrchCenteredLoader />
            ) : activeThreadError && rows.length === 0 ? (
              <OrchEmptyState
                glyph={Symbols.Error}
                title="Couldn't load run"
                subtitle={activeThreadError}
                actionLabel="Retry"
                onAction={() => {
                  if (activeThreadId) void openThread(activeThreadId, true);
                }}
              />
            ) : (
              <FlashList
                ref={listRef}
                data={rows}
                keyExtractor={(item) => item.key}
                getItemType={(item) => item.type}
                keyboardShouldPersistTaps="handled"
                maintainVisibleContentPosition={{
                  autoscrollToBottomThreshold: 0.25,
                  animateAutoScrollToBottom: false,
                  startRenderingFromBottom: true,
                }}
                onScrollBeginDrag={() => {
                  userDraggingRef.current = true;
                }}
                onScrollEndDrag={handleScrollEnd}
                onMomentumScrollEnd={handleScrollEnd}
                onScroll={handleScroll}
                scrollEventThrottle={48}
                renderItem={renderRow}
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
                          onPress={() =>
                            navigation.navigate('WorkspacePickerSheet')
                          }
                        />
                      </View>
                    ) : null}
                  </View>
                }
                contentContainerStyle={styles.listContent}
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

          {runError && (activeThreadError == null || rows.length > 0) ? (
            <View style={styles.errorWrap}>
              <OrchNotice message={runError} tone="error" />
            </View>
          ) : null}

          <InteractionDock
            interactions={pendingInteractions}
            workspaceLabel={
              activeWorkspace ? workspaceDisplayName(activeWorkspace) : ''
            }
            respondingId={respondingInteractionId}
            respondingDecision={respondingDecision}
            onRespond={respondInteraction}
          />

          <StatusDock status={taskStatus} />

          <Composer
            text={promptText}
            onChangeText={setPromptText}
            attachments={attachments}
            onRemoveAttachment={removeAttachment}
            onOpenAttachSheet={() =>
              navigation.navigate('AttachmentSheet', {
                workspaceUri: resolvedWorkspaceUri,
              })
            }
            onSend={() => void sendPrompt()}
            onStopRun={() => void cancelActiveRun()}
            onOpenModelSheet={() => navigation.navigate('ModelSheet')}
            modelLabel={activeModel?.name ?? resolvedModelId}
            thinkingLabel={thinkingLabel}
            running={running}
            sending={sendingPrompt}
            onToggleDictation={handleToggleDictation}
            indexedFilePaths={indexedPaths}
            onInsertMention={handleInsertMention}
          />
        </Animated.View>

        {expanded && dockedTarget && dockedMeta ? (
          <View
            style={[
              styles.dockedPane,
              {
                borderLeftColor: colors.outlineVariant,
                backgroundColor: dockedTerminal
                  ? TerminalBackground
                  : colors.background,
              },
            ]}
          >
            <View
              style={[
                styles.dockedHeader,
                {
                  borderBottomColor: dockedTerminal
                    ? 'rgba(255,255,255,0.08)'
                    : colors.outlineVariant,
                },
              ]}
            >
              {dockedStack.length > 1 ? (
                <OrchIconButton
                  glyph={Symbols.ArrowBack}
                  size="extra-small"
                  color={dockedTerminal ? TerminalForeground : colors.onSurface}
                  accessibilityLabel="Back in inspector"
                  onPress={() => setDockedStack((prev) => prev.slice(0, -1))}
                />
              ) : null}
              <View style={styles.dockedTitleWrap}>
                <Text
                  numberOfLines={1}
                  style={[
                    OrchTextStyles.titleSmall,
                    {
                      color: dockedTerminal
                        ? TerminalForeground
                        : colors.onSurface,
                    },
                  ]}
                >
                  {dockedMeta.title}
                </Text>
                {dockedMeta.subtitle ? (
                  <Text
                    numberOfLines={1}
                    style={[
                      OrchTextStyles.bodySmall,
                      {
                        color: dockedTerminal
                          ? '#A9A29C'
                          : colors.onSurfaceVariant,
                      },
                    ]}
                  >
                    {dockedMeta.subtitle}
                  </Text>
                ) : null}
              </View>
              <OrchIconButton
                glyph={Symbols.Close}
                size="extra-small"
                color={dockedTerminal ? TerminalForeground : colors.onSurface}
                accessibilityLabel="Close panel"
                onPress={() => setDockedStack([])}
              />
            </View>
            <View style={styles.flex}>
              <InspectorPanelBody
                target={dockedTarget}
                allowMention
                onOpenArtifact={(nextTarget) =>
                  openInspectorTarget(nextTarget, true)
                }
                onMentionPath={handleInsertMentionFromArtifact}
              />
            </View>
          </View>
        ) : null}
      </View>

      <Modal
        visible={menuVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setMenuVisible(false)}
      >
        <Pressable
          style={styles.menuBackdrop}
          onPress={() => setMenuVisible(false)}
        >
          <View
            style={[
              styles.menuCard,
              {
                top: insets.top + 52,
                backgroundColor: colors.surfaceContainerHigh,
              },
            ]}
          >
            <Pressable
              onPress={() => {
                setMenuVisible(false);
                appliedParamsRef.current = '::';
                navigation.setParams({ threadId: undefined, workspaceUri: undefined });
                startNewChat();
              }}
              android_ripple={{ color: `${colors.onSurface}18` }}
              style={styles.menuItem}
            >
              <Symbol glyph={Symbols.Add} size={18} color={colors.onSurface} />
              <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
                New run
              </Text>
            </Pressable>
            <View
              style={[styles.menuDivider, { backgroundColor: colors.outlineVariant }]}
            />
            <Pressable
              onPress={() => {
                setMenuVisible(false);
                navigation.navigate('UsageSheet');
              }}
              android_ripple={{ color: `${colors.onSurface}18` }}
              style={styles.menuItem}
            >
              <Symbol glyph={Symbols.Memory} size={18} color={colors.onSurface} />
              <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
                Usage & budget
              </Text>
            </Pressable>
            <View
              style={[styles.menuDivider, { backgroundColor: colors.outlineVariant }]}
            />
            <Pressable
              onPress={() => {
                setMenuVisible(false);
                navigation.navigate('ToolRulesSheet');
              }}
              android_ripple={{ color: `${colors.onSurface}18` }}
              style={styles.menuItem}
            >
              <Symbol glyph={Symbols.Shield} size={18} color={colors.onSurface} />
              <Text style={[OrchTextStyles.bodyLarge, { color: colors.onSurface }]}>
                Tool approval rules
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </OrchScaffold>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  splitRow: {
    flex: 1,
    flexDirection: 'row',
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
  emptyWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
  wsPickerRow: {
    marginTop: 4,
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
  menuBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.12)',
  },
  menuCard: {
    position: 'absolute',
    right: 12,
    minWidth: 210,
    borderRadius: OrchShapes.large,
    elevation: 6,
    overflow: 'hidden',
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  menuDivider: {
    height: StyleSheet.hairlineWidth,
  },
});
