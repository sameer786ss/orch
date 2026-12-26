import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, StyleSheet, View } from 'react-native';
import { Menu } from 'react-native-paper';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OrchActionChip, OrchIconButton, OrchIconGroup, OrchIconGroupItem } from '../components/Actions';
import { OrchEmptyState, OrchNotice } from '../components/Feedback';
import { useNowMillis } from '../components/HomeChrome';
import { OrchCenteredLoader } from '../components/Progress';
import { OrchScaffold, OrchTopBar } from '../components/ScreenLayout';
import { Composer } from '../components/chat/Composer';
import { InteractionDock } from '../components/chat/InteractionDock';
import { ChatRowRenderer } from '../components/chat/MessageRows';
import { StatusDock } from '../components/chat/StatusDock';
import { useAppStore } from '../data/appStore';
import { rowsOfTimeline, type WorkedBlockDto } from '../data/chatRows';
import { Symbol, Symbols } from '../icons/Symbols';
import { OrchDimens, useOrchTheme } from '../theme/theme';
import { workspaceDisplayName } from '../utils/workspaceDisplay';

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
  onOpenWorkPanel: (block: WorkedBlockDto) => void;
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
  const listRef = useRef<FlatList>(null);
  const [menuVisible, setMenuVisible] = useState(false);

  const {
    activeThreadId,
    activeThreadLoading,
    activeThreadError,
    draftWorkspaceUri,
    draftModelId,
    defaultModelId,
    activeWorkspaceUri,
    threads,
    workspaces,
    models,
    timeline,
    promptText,
    attachments,
    sendingPrompt,
    respondingInteractionId,
    dictating,
    dictationConnecting,
    dictationLevels,
    dictationError,
    setPromptText,
    removeAttachment,
    sendPrompt,
    cancelActiveRun,
    respondInteraction,
    startDictation,
    stopDictation,
    getIndexedFilePaths,
  } = useAppStore();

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

  const running =
    timeline.activeRun != null &&
    (timeline.activeRun.status === 'running' ||
      timeline.activeRun.status === 'waiting_interaction');

  const nowMs = useNowMillis(running, 1000);
  const rows = useMemo(
    () => rowsOfTimeline(timeline.blocks, running, nowMs),
    [timeline.blocks, running, nowMs],
  );

  const indexedPaths = useMemo(
    () => (resolvedWorkspaceUri ? getIndexedFilePaths(resolvedWorkspaceUri) : []),
    [resolvedWorkspaceUri, getIndexedFilePaths],
  );

  useEffect(() => {
    if (rows.length > 0) {
      requestAnimationFrame(() => {
        listRef.current?.scrollToEnd({ animated: true });
      });
    }
  }, [rows.length]);

  const handleInsertMention = (filePath: string) => {
    const next = promptText.replace(/(^|\s)@([^\s@]*)$/, `$1@${filePath} `);
    setPromptText(next);
  };

  const handleToggleDictation = () => {
    if (dictating) {
      void stopDictation();
    } else {
      void startDictation();
    }
  };

  const title = activeThread?.title || 'New run';
  const subtitle = activeWorkspace
    ? workspaceDisplayName(activeWorkspace)
    : 'No workspace';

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
                    glyph={Symbols.MoreVert}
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
                    <Symbol glyph={Symbols.BarChart} size={18} color={colors.onSurface} />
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
        behavior="padding"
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
              renderItem={({ item }) => (
                <ChatRowRenderer
                  row={item}
                  onOpenWorkPanel={onOpenWorkPanel}
                  onOpenWorkspaceFile={(fullPath, fileTitle) =>
                    onOpenArtifact({
                      path: fullPath,
                      title: fileTitle,
                      workspaceUri: resolvedWorkspaceUri,
                    })
                  }
                  onOpenUserAttachment={(att) =>
                    onOpenArtifact({
                      path: att.name,
                      title: att.name,
                      localUri: att.dataUrl,
                      mime: att.mime,
                    })
                  }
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
                        glyph={Symbols.Folder}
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
        </View>

        {activeThreadError ? (
          <View style={styles.errorWrap}>
            <OrchNotice message={activeThreadError} tone="error" />
          </View>
        ) : null}

        <InteractionDock
          interactions={timeline.pendingInteractions}
          workspaceLabel={activeWorkspace ? workspaceDisplayName(activeWorkspace) : ''}
          respondingId={respondingInteractionId}
          onRespond={(interactionId, payload) =>
            void respondInteraction(interactionId, payload)
          }
        />

        <StatusDock status={timeline.taskStatus} />

        <View style={{ paddingBottom: Math.max(4, insets.bottom) }}>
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
            dictating={dictating}
            dictationConnecting={dictationConnecting}
            dictationLevels={dictationLevels}
            dictationError={dictationError}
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
  errorWrap: {
    paddingHorizontal: OrchDimens.DockGutter,
    paddingBottom: 6,
    maxWidth: OrchDimens.DockMaxWidth,
    width: '100%',
    alignSelf: 'center',
  },
});
