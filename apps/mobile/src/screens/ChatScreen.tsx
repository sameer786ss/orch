import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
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
import {
  KeyboardController,
  useKeyboardHandler,
} from 'react-native-keyboard-controller';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { OrchActionChip, OrchIconButton } from '../components/Actions';
import { OrchEmptyState, OrchNotice } from '../components/Feedback';
import { OrchCenteredLoader } from '../components/Progress';
import { Composer } from '../components/chat/Composer';
import { InteractionDock } from '../components/chat/InteractionDock';
import { ChatRowRenderer } from '../components/chat/MessageRows';
import { StatusDock } from '../components/chat/StatusDock';
import {
  DockedInspectorPane,
  insertChatMention,
} from './InspectorScreen';
import {
  rowsOfTimeline,
  type ChatRow,
  type UserBubbleAttachment,
} from '../data/chatRows';
import { useChatStore } from '../data/chatStore';
import { useChatScreenContext } from '../data/selectors';
import { Symbols } from '../icons/Symbols';
import type { InspectorTarget, RootStackParamList } from '../navigation/types';
import {
  OrchDimens,
  useOrchAdaptiveInfo,
  useOrchTheme,
} from '../theme/theme';
import { OrchTextStyles } from '../theme/typography';
import { workspaceDisplayName } from '../utils/workspaceDisplay';

const SCROLL_BOTTOM_THRESHOLD = 48;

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
  const respondingInteractionId = useChatStore(
    (s) => s.respondingInteractionId,
  );
  const respondingDecision = useChatStore((s) => s.respondingDecision);

  const openThread = useChatStore((s) => s.openThread);
  const startNewChat = useChatStore((s) => s.startNewChat);
  const respondInteraction = useChatStore((s) => s.respondInteraction);

  const {
    activeThread,
    workspaces,
    resolvedWorkspaceUri,
    activeWorkspace,
    modelId: resolvedModelId,
    model: activeModel,
    thinkingLevel,
  } = useChatScreenContext();

  // Sync incoming threadId navigation param only when it actually changes
  const paramThreadId = route.params?.threadId;
  useEffect(() => {
    if (!paramThreadId || appliedParamsRef.current === paramThreadId) return;
    appliedParamsRef.current = paramThreadId;
    if (useChatStore.getState().activeThreadId !== paramThreadId) {
      void openThread(paramThreadId);
    }
  }, [paramThreadId, openThread]);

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

  // Scroll to bottom once when user submits a prompt (streaming growth is handled by FlashList maintainVisibleContentPosition)
  useEffect(() => {
    if (!pendingSend) return;
    pinnedToBottomRef.current = true;
    userDraggingRef.current = false;
    setShowJumpToBottom(false);
    const raf = requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: false });
    });
    return () => cancelAnimationFrame(raf);
  }, [pendingSend]);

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

  const handleOpenAttachSheet = useCallback(() => {
    navigation.navigate('AttachmentSheet');
  }, [navigation]);

  const handleOpenModelSheet = useCallback(() => {
    navigation.navigate('ModelSheet');
  }, [navigation]);

  const handleInsertMentionFromArtifact = useCallback(
    (filePath: string) => {
      insertChatMention(filePath);
      if (expanded) {
        setDockedStack([]);
      }
    },
    [expanded],
  );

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
    (att: UserBubbleAttachment) => {
      openInspectorTarget({
        type: 'artifact',
        request: {
          path: att.name,
          title: att.name,
          localUri: att.uri,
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

  useLayoutEffect(() => {
    navigation.setOptions({
      headerTitle: () => (
        <View style={styles.nativeHeaderTitle}>
          <Text
            numberOfLines={1}
            style={[OrchTextStyles.titleMedium, { color: colors.onSurface }]}
          >
            {title}
          </Text>
          <Text
            numberOfLines={1}
            style={[OrchTextStyles.bodySmall, { color: colors.onSurfaceVariant }]}
          >
            {subtitle}
          </Text>
        </View>
      ),
      headerRight: () => (
        <View style={styles.topActions}>
          {resolvedWorkspaceUri ? (
            <>
              <OrchIconButton
                glyph={Symbols.FolderOpen}
                selected={dockedTarget?.type === 'files'}
                color={
                  dockedTarget?.type === 'files'
                    ? colors.primary
                    : colors.onSurface
                }
                accessibilityLabel="Workspace files"
                onPress={() =>
                  openInspectorTarget({
                    type: 'files',
                    workspaceUri: resolvedWorkspaceUri,
                  })
                }
              />
              <OrchIconButton
                glyph={Symbols.Terminal}
                selected={dockedTarget?.type === 'terminal'}
                color={
                  dockedTarget?.type === 'terminal'
                    ? colors.primary
                    : colors.onSurface
                }
                accessibilityLabel="Sandbox terminal"
                onPress={() =>
                  openInspectorTarget({
                    type: 'terminal',
                    workspaceUri: resolvedWorkspaceUri,
                  })
                }
              />
            </>
          ) : null}

          {activeThreadId ? (
            <OrchIconButton
              glyph={Symbols.Add}
              accessibilityLabel="New run"
              onPress={() => startNewChat(resolvedWorkspaceUri)}
            />
          ) : null}
        </View>
      ),
    });
  }, [
    navigation,
    title,
    subtitle,
    colors.onSurface,
    colors.onSurfaceVariant,
    colors.primary,
    resolvedWorkspaceUri,
    activeThreadId,
    startNewChat,
    dockedTarget?.type,
    openInspectorTarget,
  ]);

  return (
    <View style={[styles.flex, { backgroundColor: colors.background }]}>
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
                keyboardDismissMode="on-drag"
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
                  <Pressable
                    onPress={() => void KeyboardController.dismiss()}
                    style={styles.emptyWrap}
                  >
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
                  </Pressable>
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
            workspaceUri={resolvedWorkspaceUri}
            onOpenAttachSheet={handleOpenAttachSheet}
            onOpenModelSheet={handleOpenModelSheet}
            modelLabel={activeModel?.name ?? resolvedModelId}
            thinkingLabel={thinkingLabel}
            running={running}
          />
        </Animated.View>

        {expanded && dockedTarget ? (
          <DockedInspectorPane
            target={dockedTarget}
            workspaceName={
              activeWorkspace ? workspaceDisplayName(activeWorkspace) : undefined
            }
            canGoBack={dockedStack.length > 1}
            onBack={() => setDockedStack((prev) => prev.slice(0, -1))}
            onClose={() => setDockedStack([])}
            onOpenArtifact={(nextTarget) => openInspectorTarget(nextTarget, true)}
            onMentionPath={handleInsertMentionFromArtifact}
          />
        ) : null}
      </View>
    </View>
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
  nativeHeaderTitle: {
    maxWidth: 200,
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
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
});
