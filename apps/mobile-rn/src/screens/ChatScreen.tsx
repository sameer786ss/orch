import type { ApprovalDecision, ClientLimitsDto, ModelOptionDto } from "@orch/api-client";
import { FlashList, type FlashListRef } from "@shopify/flash-list";
import { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AmbientBackdrop } from "../components/AmbientBackdrop";
import { Codicon, Codicons } from "../components/Codicon";
import {
  OrchCenteredShimmer,
  OrchEmptyMessage,
  OrchHeaderIconButton,
} from "../components/OrchPrimitives";
import { Composer, type PendingAttachment } from "../components/chat/Composer";
import { ChatRowView } from "../components/chat/MessageRows";
import { rowsOfTimeline, type ChatRow } from "../state/chatRows";
import { isRunActive, useChatStore } from "../state/chatStore";
import { useConnectorsQuery } from "../state/connectorsStore";
import { useWorkspaceSelection } from "../state/workspaceStore";
import { useOrchAdaptive } from "../theme/OrchTheme";
import { OrchColors, OrchDimens, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

export function ChatScreen({
  isExpanded,
  limits,
  selectedModel,
  attachments,
  onMenu,
  onPickWorkspace,
  onOpenExplorer,
  onOpenTerminal,
  onPickModel,
  onOpenAttach,
  onRemoveAttachment,
  onSend,
  onOpenFile,
  onNotice,
}: {
  isExpanded: boolean;
  limits?: ClientLimitsDto;
  selectedModel: ModelOptionDto | null;
  attachments: PendingAttachment[];
  onMenu: () => void;
  onPickWorkspace: () => void;
  onOpenExplorer: () => void;
  onOpenTerminal: () => void;
  onPickModel: () => void;
  onOpenAttach: () => void;
  onRemoveAttachment: (id: string) => void;
  onSend: (text: string) => Promise<void>;
  onOpenFile: (path: string) => void;
  onNotice: (msg: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const adaptive = useOrchAdaptive();
  const listRef = useRef<FlashListRef<ChatRow>>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);

  const thread = useChatStore((s) => s.thread);
  const activeRun = useChatStore((s) => s.activeRun);
  const blocks = useChatStore((s) => s.blocks);
  const pendingInteractions = useChatStore((s) => s.pendingInteractions);
  const submittingInteractions = useChatStore((s) => s.submittingInteractions);
  const loadingThread = useChatStore((s) => s.loadingThread);
  const loadFailed = useChatStore((s) => s.loadFailed);
  const sending = useChatStore((s) => s.sending);
  const promptTokens = useChatStore((s) => s.promptTokens);
  const contextWindow = useChatStore((s) => s.contextWindow);
  const error = useChatStore((s) => s.error);
  const cancel = useChatStore((s) => s.cancel);
  const respondInteraction = useChatStore((s) => s.respondInteraction);

  const selectedWorkspaceUri = useWorkspaceSelection((s) => s.selectedWorkspaceUri);
  const selectedWorkspaceLabel = useWorkspaceSelection((s) => s.selectedWorkspaceLabel);
  const { data: connectors } = useConnectorsQuery(true);

  const connectorIcons = useMemo(() => {
    const map: Record<string, string> = {};
    for (const c of connectors ?? []) {
      if (c.logo) map[c.slug] = c.logo;
    }
    return map;
  }, [connectors]);

  const streaming = isRunActive(activeRun);
  const effectiveWorkspaceUri = thread?.workspaceUri ?? selectedWorkspaceUri;
  const effectiveWorkspaceLabel = thread?.workspaceLabel ?? selectedWorkspaceLabel;

  const rows = useMemo(
    () => rowsOfTimeline(blocks, pendingInteractions, activeRun?.status, error),
    [blocks, pendingInteractions, activeRun?.status, error],
  );

  const activeWindow = contextWindow || selectedModel?.contextWindow || 0;
  const usagePct =
    activeWindow > 0 && promptTokens > 0
      ? Math.min(100, Math.round((promptTokens / activeWindow) * 100))
      : 0;

  const scrollToBottom = () => {
    if (rows.length === 0) return;
    listRef.current?.scrollToEnd({ animated: true });
  };

  return (
    <View style={styles.root}>
      <AmbientBackdrop intensity={0.85} />

      <View style={[styles.topBar, { paddingTop: insets.top + 6 }]}>
        <View style={styles.topLeft}>
          {!isExpanded ? (
            <OrchHeaderIconButton glyph={Codicons.Menu} onPress={onMenu} />
          ) : null}
          <Pressable
            onPress={onPickWorkspace}
            style={({ pressed }) => [styles.workspacePill, pressed && { opacity: 0.8 }]}
          >
            <Codicon glyph={Codicons.Folder} size={14} color={OrchColors.textSecondary} />
            <Text style={styles.workspaceLabel} numberOfLines={1}>
              {effectiveWorkspaceLabel}
            </Text>
            <Codicon glyph={Codicons.ChevronDown} size={12} color={OrchColors.textSecondary} />
          </Pressable>
        </View>

        <View style={styles.topRight}>
          <Pressable
            onPress={onPickModel}
            style={({ pressed }) => [styles.modelPill, pressed && { opacity: 0.8 }]}
          >
            <Text style={styles.modelLabel} numberOfLines={1}>
              {selectedModel?.name ?? "Model"}
            </Text>
          </Pressable>
          <OrchHeaderIconButton glyph={Codicons.FolderOpened} onPress={onOpenExplorer} size={18} />
          <OrchHeaderIconButton glyph={Codicons.Terminal} onPress={onOpenTerminal} size={18} />
        </View>
      </View>

      {usagePct > 0 ? (
        <View style={styles.usageTrack}>
          <View style={[styles.usageFill, { width: `${usagePct}%` }]} />
        </View>
      ) : null}

      <KeyboardAvoidingView
        behavior="padding"
        keyboardVerticalOffset={0}
        style={styles.body}
      >
        <View style={styles.timelineWrap}>
          {loadingThread && rows.length === 0 ? (
            <OrchCenteredShimmer />
          ) : rows.length === 0 ? (
            <View style={styles.emptyCenter}>
              <OrchEmptyMessage
                text="Ready when you are"
                subtitle="Ask Orch to inspect code, run commands, or ship changes in your cloud workspace."
              />
            </View>
          ) : (
            <FlashList
              ref={listRef}
              data={rows}
              keyExtractor={(item) => item.key}
              keyboardDismissMode="interactive"
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                paddingHorizontal: adaptive.horizontalMargin,
                paddingTop: 12,
                paddingBottom: 24,
              }}
              onContentSizeChange={() => {
                if (!showScrollDown && rows.length > 0) {
                  listRef.current?.scrollToEnd({ animated: false });
                }
              }}
              onScroll={(ev) => {
                const { contentOffset, contentSize, layoutMeasurement } = ev.nativeEvent;
                const distFromBottom =
                  contentSize.height - (contentOffset.y + layoutMeasurement.height);
                setShowScrollDown(distFromBottom > 140);
              }}
              renderItem={({ item }) => (
                <View style={styles.rowContainer}>
                  <View style={styles.rowInner}>
                    <ChatRowView
                      row={item}
                      submittingInteractions={submittingInteractions}
                      connectorIcons={connectorIcons}
                      onOpenFile={onOpenFile}
                      onApproveTool={(id: string, decision: ApprovalDecision) =>
                        void respondInteraction(id, { decision })
                      }
                      onRespondQuestion={(id: string, answer: string) =>
                        void respondInteraction(id, { answer })
                      }
                    />
                  </View>
                </View>
              )}
            />
          )}

          {showScrollDown ? (
            <Pressable onPress={scrollToBottom} style={styles.scrollDownBtn}>
              <Codicon glyph={Codicons.ArrowDown} size={18} color={OrchColors.textPrimary} />
            </Pressable>
          ) : null}
        </View>

        <View
          style={[
            styles.composerOuter,
            {
              paddingHorizontal: adaptive.horizontalMargin,
              paddingBottom: Math.max(insets.bottom, 10),
            },
          ]}
        >
          <View style={styles.composerInner}>
            <Composer
              workspaceUri={effectiveWorkspaceUri}
              limits={limits}
              streaming={streaming}
              sending={sending}
              disabled={loadingThread || loadFailed}
              attachments={attachments}
              onOpenAttach={onOpenAttach}
              onRemoveAttachment={onRemoveAttachment}
              onSend={onSend}
              onCancelRun={() => void cancel()}
              onNotice={onNotice}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: OrchColors.background,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingBottom: 8,
    borderBottomWidth: 1,
    borderBottomColor: OrchGlass.divider,
    gap: 8,
  },
  topLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flex: 1,
  },
  topRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  workspacePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    backgroundColor: OrchColors.surface,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    borderRadius: OrchRadii.full,
    paddingHorizontal: 12,
    paddingVertical: 7,
    maxWidth: 190,
  },
  workspaceLabel: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    fontWeight: "600",
    color: OrchColors.textPrimary,
    flexShrink: 1,
  },
  modelPill: {
    backgroundColor: OrchColors.surface,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    borderRadius: OrchRadii.full,
    paddingHorizontal: 10,
    paddingVertical: 6,
    maxWidth: 130,
  },
  modelLabel: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    fontWeight: "500",
    color: OrchColors.textSecondary,
  },
  usageTrack: {
    height: 2,
    backgroundColor: OrchColors.surface,
    width: "100%",
  },
  usageFill: {
    height: "100%",
    backgroundColor: OrchColors.accent,
  },
  body: {
    flex: 1,
  },
  timelineWrap: {
    flex: 1,
    position: "relative",
  },
  emptyCenter: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  rowContainer: {
    width: "100%",
    alignItems: "center",
    marginBottom: 14,
  },
  rowInner: {
    width: "100%",
    maxWidth: OrchDimens.contentMaxWidth,
  },
  scrollDownBtn: {
    position: "absolute",
    right: 18,
    bottom: 14,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: OrchColors.surfaceRaised,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorderHighlighted,
    alignItems: "center",
    justifyContent: "center",
  },
  composerOuter: {
    paddingTop: 6,
    alignItems: "center",
  },
  composerInner: {
    width: "100%",
    maxWidth: OrchDimens.contentMaxWidth,
  },
});
