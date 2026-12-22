import type { BudgetStatusDto } from "@orch/api-client";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { CodiconLoading, Codicons } from "../components/Codicon";
import {
  OrchAlertDialog,
  OrchBanner,
  OrchBottomSheetModal,
  OrchCard,
  OrchSecondaryButton,
  OrchSheetHeader,
  OrchUserAvatar,
} from "../components/OrchPrimitives";
import { ENV } from "../config/env";
import { OrchColors, OrchDimens, OrchFonts } from "../theme/tokens";

export function AccountSheet({
  visible,
  name,
  email,
  photoUrl,
  budget,
  budgetLoading,
  budgetError,
  onRetryBudget,
  onSignOut,
  onDismiss,
}: {
  visible: boolean;
  name: string | null;
  email: string | null;
  photoUrl: string | null;
  budget: BudgetStatusDto | null;
  budgetLoading: boolean;
  budgetError: string | null;
  onRetryBudget: () => void;
  onSignOut: () => void;
  onDismiss: () => void;
}) {
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const displayName = name?.trim() || "Signed in";
  const displayEmail = email?.trim() || null;

  const spent = Math.max(0, budget?.spentUsd ?? 0);
  const limit = Math.max(0, budget?.limitUsd ?? 0);
  const ratio = limit > 0 ? Math.min(1, Math.max(0, spent / limit)) : 0;
  const nearLimit = Boolean(budget?.exceeded || (limit > 0 && ratio > 0.9));

  return (
    <>
      <OrchBottomSheetModal
        visible={visible}
        onDismiss={onDismiss}
        snapPoints={["60%", "85%"]}
        scrollable
      >
        <OrchSheetHeader title="Account" onClose={onDismiss} />
        <View style={styles.content}>
          <OrchCard highlighted>
            <View style={styles.profileRow}>
              <OrchUserAvatar
                photoUrl={photoUrl}
                fallbackLabel={name || displayEmail}
                size={OrchDimens.avatarLarge}
              />
              <View style={styles.profileText}>
                <Text style={styles.profileName} numberOfLines={1}>
                  {displayName}
                </Text>
                {displayEmail ? (
                  <Text style={styles.profileEmail} numberOfLines={1}>
                    {displayEmail}
                  </Text>
                ) : null}
              </View>
            </View>
          </OrchCard>

          {budgetError ? (
            <OrchBanner text={budgetError} isError actionLabel="Retry" onAction={onRetryBudget} />
          ) : null}

          {budgetLoading && !budget ? (
            <OrchCard>
              <View style={styles.loadingBox}>
                <CodiconLoading size={20} color={OrchColors.textSecondary} />
              </View>
            </OrchCard>
          ) : budget ? (
            <OrchCard>
              <View style={styles.budgetCard}>
                <View style={styles.budgetRow}>
                  <Text style={styles.budgetTitle}>
                    {budgetLoading ? "Refreshing usage..." : "Usage this month"}
                  </Text>
                  <Text style={styles.budgetValue}>
                    {limit > 0
                      ? `$${spent.toFixed(2)} / $${limit.toFixed(2)}`
                      : `$${spent.toFixed(2)}`}
                  </Text>
                </View>

                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.round(ratio * 100)}%`,
                        backgroundColor: nearLimit ? OrchColors.error : OrchColors.accent,
                      },
                    ]}
                  />
                </View>

                <View style={styles.budgetRow}>
                  <Text style={styles.budgetMeta}>
                    {budget.monthStart ? `Period start ${budget.monthStart}` : ""}
                  </Text>
                  {limit > 0 ? (
                    <Text
                      style={[
                        styles.budgetMeta,
                        nearLimit && { color: OrchColors.error },
                      ]}
                    >
                      {`$${Math.max(0, budget.remainingUsd).toFixed(2)} left`}
                    </Text>
                  ) : null}
                </View>

                {budget.exceeded ? (
                  <OrchBanner text="Monthly usage limit reached." isError />
                ) : null}
              </View>
            </OrchCard>
          ) : null}

          <OrchSecondaryButton
            text="Sign out"
            icon={Codicons.SignOut}
            onPress={() => setConfirmSignOut(true)}
          />

          <Text style={styles.version}>{`Orch ${ENV.versionName}`}</Text>
        </View>
      </OrchBottomSheetModal>

      <OrchAlertDialog
        visible={confirmSignOut}
        title="Sign out?"
        message="You will need to sign in again to access your workspaces and chats."
        confirmLabel="Sign out"
        confirmColor={OrchColors.error}
        onDismiss={() => setConfirmSignOut(false)}
        onConfirm={() => {
          setConfirmSignOut(false);
          onSignOut();
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: OrchDimens.screenPadding,
    gap: OrchDimens.sectionGap,
  },
  profileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
  },
  profileText: {
    flex: 1,
    gap: 2,
  },
  profileName: {
    fontFamily: OrchFonts.display,
    fontSize: 16,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  profileEmail: {
    fontFamily: OrchFonts.body,
    fontSize: 13,
    color: OrchColors.textSecondary,
  },
  loadingBox: {
    alignItems: "center",
    paddingVertical: 12,
  },
  budgetCard: {
    gap: 10,
  },
  budgetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  budgetTitle: {
    fontFamily: OrchFonts.display,
    fontSize: 15,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  budgetValue: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: OrchColors.obsidianDeep,
    overflow: "hidden",
  },
  progressFill: {
    height: "100%",
    borderRadius: 3,
  },
  budgetMeta: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
  version: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
    textAlign: "center",
  },
});
