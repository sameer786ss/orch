import type { BudgetStatusDto, ThreadSummaryDto } from "@orch/api-client";
import { DEFAULT_WORKSPACE_LABEL } from "@orch/protocol";
import { FlashList } from "@shopify/flash-list";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Codicon, Codicons } from "../components/Codicon";
import {
  OrchAlertDialog,
  OrchBanner,
  OrchDivider,
  OrchPrimaryButton,
  OrchSearchBar,
  OrchShimmerText,
  OrchUserAvatar,
} from "../components/OrchPrimitives";
import { OrchColors, OrchDimens, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

function formatRelativeTime(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return "now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h`;
  return `${Math.floor(diffSec / 86_400)}d`;
}

export function SessionsDrawer({
  sessions,
  activeThreadId,
  workspacesFailed,
  loadFailed,
  userName,
  userPhotoUrl,
  budget,
  onConnectorsScreen,
  connectedConnectorCount,
  onRetry,
  onNewChat,
  onConnectors,
  onOpenThread,
  onDeleteThread,
  onAccount,
}: {
  sessions: ThreadSummaryDto[];
  activeThreadId: string | null;
  workspacesFailed: boolean;
  loadFailed: boolean;
  userName: string | null;
  userPhotoUrl: string | null;
  budget: BudgetStatusDto | null;
  onConnectorsScreen: boolean;
  connectedConnectorCount: number;
  onRetry: () => void;
  onNewChat: () => void;
  onConnectors: () => void;
  onOpenThread: (threadId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onAccount: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState("");
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    if (sessions.length === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [sessions.length]);

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const filteredSessions = useMemo(() => {
    if (!trimmedQuery) return sessions;
    return sessions.filter((s) => {
      const title = (s.title || "New chat").toLowerCase();
      const ws = (s.workspaceLabel || DEFAULT_WORKSPACE_LABEL).toLowerCase();
      return title.includes(trimmedQuery) || ws.includes(trimmedQuery);
    });
  }, [sessions, trimmedQuery]);

  return (
    <View
      style={[
        styles.root,
        {
          paddingTop: insets.top + 8,
          paddingBottom: insets.bottom + 8,
        },
      ]}
    >
      <View style={styles.brandRow}>
        <Image
          source={require("../../assets/images/orch-logo.png")}
          style={styles.brandLogo}
          contentFit="contain"
        />
        <Text style={styles.brandTitle}>Orch</Text>
      </View>

      <View style={styles.topControls}>
        <OrchPrimaryButton
          text="New chat"
          icon={Codicons.Add}
          onPress={onNewChat}
          style={styles.newChatBtn}
        />

        <Pressable
          onPress={onConnectors}
          style={({ pressed }) => [
            styles.connectorsRow,
            onConnectorsScreen && styles.connectorsRowActive,
            pressed && { opacity: 0.85 },
          ]}
        >
          <Codicon
            glyph={Codicons.Extensions}
            size={18}
            color={onConnectorsScreen ? OrchColors.accent : OrchColors.textPrimary}
          />
          <Text style={styles.connectorsLabel}>Connectors</Text>
          {connectedConnectorCount > 0 ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{connectedConnectorCount}</Text>
            </View>
          ) : null}
        </Pressable>

        <OrchSearchBar
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder="Search chats"
        />
      </View>

      {workspacesFailed || loadFailed ? (
        <View style={styles.bannerWrap}>
          <OrchBanner
            text="Unable to sync sessions"
            isError
            actionLabel="Retry"
            onAction={onRetry}
          />
        </View>
      ) : null}

      <View style={styles.listWrap}>
        <FlashList
          data={filteredSessions}
          keyExtractor={(item) => item.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.listContent}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyText}>
                {trimmedQuery ? "No matching chats" : "No conversations yet"}
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            const selected = item.id === activeThreadId && !onConnectorsScreen;
            const live =
              item.activeRunStatus === "running" ||
              item.activeRunStatus === "waiting_interaction";
            const title = item.title.trim() || "New chat";
            const wsLabel = item.workspaceLabel.trim() || DEFAULT_WORKSPACE_LABEL;

            return (
              <Pressable
                onPress={() => onOpenThread(item.id)}
                onLongPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  setPendingDeleteId(item.id);
                }}
                style={({ pressed }) => [
                  styles.sessionRow,
                  selected && styles.sessionRowActive,
                  pressed && { opacity: 0.8 },
                ]}
              >
                <View style={styles.sessionMain}>
                  {live ? (
                    <OrchShimmerText text={title} fontSize={14} />
                  ) : (
                    <Text
                      style={[styles.sessionTitle, selected && styles.sessionTitleActive]}
                      numberOfLines={1}
                    >
                      {title}
                    </Text>
                  )}
                  <Text style={styles.sessionMeta} numberOfLines={1}>
                    {wsLabel}
                    {item.activeRunStatus === "waiting_interaction" ? " · Needs input" : ""}
                  </Text>
                </View>
                <Text style={styles.sessionTime}>
                  {formatRelativeTime(item.updatedAt, nowMs)}
                </Text>
              </Pressable>
            );
          }}
        />
      </View>

      <OrchDivider />

      <Pressable
        onPress={onAccount}
        style={({ pressed }) => [styles.accountFooter, pressed && { opacity: 0.8 }]}
      >
        <OrchUserAvatar
          photoUrl={userPhotoUrl}
          fallbackLabel={userName}
          size={OrchDimens.avatarSmall}
        />
        <View style={styles.accountInfo}>
          <Text style={styles.accountName} numberOfLines={1}>
            {userName || "Account"}
          </Text>
          {budget ? (
            <Text style={styles.accountBudget} numberOfLines={1}>
              {`$${budget.spentUsd.toFixed(2)} / $${budget.limitUsd.toFixed(2)}`}
            </Text>
          ) : null}
        </View>
        <Codicon glyph={Codicons.ChevronRight} size={16} color={OrchColors.textSecondary} />
      </Pressable>

      <OrchAlertDialog
        visible={pendingDeleteId !== null}
        title="Delete chat?"
        message="This permanently removes this conversation and its history."
        confirmLabel="Delete"
        confirmColor={OrchColors.error}
        onDismiss={() => setPendingDeleteId(null)}
        onConfirm={() => {
          if (pendingDeleteId) onDeleteThread(pendingDeleteId);
          setPendingDeleteId(null);
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: OrchColors.obsidianDeep,
    borderRightWidth: 1,
    borderRightColor: OrchGlass.cardBorder,
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  brandLogo: {
    width: 26,
    height: 26,
  },
  brandTitle: {
    fontFamily: OrchFonts.display,
    fontSize: 20,
    fontWeight: "700",
    color: OrchColors.textPrimary,
  },
  topControls: {
    paddingHorizontal: 14,
    gap: 10,
    paddingBottom: 10,
  },
  newChatBtn: {
    height: 44,
  },
  connectorsRow: {
    height: 42,
    borderRadius: OrchRadii.md,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    backgroundColor: OrchColors.surface,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 10,
  },
  connectorsRowActive: {
    borderColor: OrchGlass.cardBorderHighlighted,
    backgroundColor: OrchColors.surfaceRaised,
  },
  connectorsLabel: {
    flex: 1,
    fontFamily: OrchFonts.body,
    fontSize: 14,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: OrchColors.surfaceRaised,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontFamily: OrchFonts.body,
    fontSize: 11,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  bannerWrap: {
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  listWrap: {
    flex: 1,
  },
  listContent: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  emptyWrap: {
    paddingVertical: 32,
    alignItems: "center",
  },
  emptyText: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    color: OrchColors.textSecondary,
  },
  sessionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: OrchRadii.md,
    marginBottom: 2,
  },
  sessionRowActive: {
    backgroundColor: OrchColors.surfaceElevated,
  },
  sessionMain: {
    flex: 1,
    gap: 2,
  },
  sessionTitle: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    fontWeight: "500",
    color: OrchColors.textPrimary,
  },
  sessionTitleActive: {
    fontWeight: "600",
  },
  sessionMeta: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
  sessionTime: {
    fontFamily: OrchFonts.body,
    fontSize: 11,
    color: OrchColors.textSecondary,
  },
  accountFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 6,
  },
  accountInfo: {
    flex: 1,
    gap: 2,
  },
  accountName: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  accountBudget: {
    fontFamily: OrchFonts.body,
    fontSize: 11,
    color: OrchColors.textSecondary,
  },
});
