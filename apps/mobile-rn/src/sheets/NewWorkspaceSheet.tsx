import { useState } from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import { Codicons } from "../components/Codicon";
import {
  OrchBanner,
  OrchBottomSheetModal,
  OrchPrimaryButton,
  OrchSheetHeader,
  OrchTextField,
} from "../components/OrchPrimitives";
import { OrchColors, OrchDimens, OrchFonts, OrchGlass, OrchRadii } from "../theme/tokens";

function isValidRepoUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && Boolean(parsed.host);
  } catch {
    return false;
  }
}

export function NewWorkspaceSheet({
  visible,
  busy,
  error,
  onClearError,
  onCreateWorkspace,
  onDismiss,
}: {
  visible: boolean;
  busy: boolean;
  error: string | null;
  onClearError: () => void;
  onCreateWorkspace: (label: string, repoUrl: string | null, initGit: boolean) => void;
  onDismiss: () => void;
}) {
  const [label, setLabel] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [initGit, setInitGit] = useState(false);
  const [attempted, setAttempted] = useState(false);

  const labelError = attempted && label.trim().length === 0 ? "Workspace name is required." : null;
  const urlError =
    repoUrl.trim().length > 0 && !isValidRepoUrl(repoUrl)
      ? "Enter a valid http:// or https:// repository URL."
      : null;

  const submit = () => {
    setAttempted(true);
    if (!label.trim() || urlError || busy) return;
    const cleanRepo = repoUrl.trim() || null;
    onCreateWorkspace(label.trim(), cleanRepo, cleanRepo === null && initGit);
  };

  return (
    <OrchBottomSheetModal
      visible={visible}
      onDismiss={() => {
        setAttempted(false);
        onDismiss();
      }}
      snapPoints={["62%", "85%"]}
      scrollable
    >
      <OrchSheetHeader
        title="New workspace"
        subtitle="Create a cloud sandbox workspace"
        onClose={onDismiss}
      />

      <View style={styles.content}>
        {error ? (
          <OrchBanner text={error} isError actionLabel="Dismiss" onAction={onClearError} />
        ) : null}

        <OrchTextField
          label="Workspace name"
          value={label}
          onChangeText={setLabel}
          placeholder="my-project"
          errorText={labelError}
          returnKeyType="next"
        />

        <OrchTextField
          label="Git repository URL (optional)"
          value={repoUrl}
          onChangeText={setRepoUrl}
          placeholder="https://github.com/org/repo"
          errorText={urlError}
          keyboardType="url"
          returnKeyType="done"
          onSubmitEditing={submit}
        />

        {repoUrl.trim().length === 0 ? (
          <View style={styles.switchRow}>
            <View style={styles.switchText}>
              <Text style={styles.switchTitle}>Initialize Git repository</Text>
              <Text style={styles.switchSub}>Run git init inside the new cloud sandbox</Text>
            </View>
            <Switch
              value={initGit}
              onValueChange={setInitGit}
              trackColor={{ false: OrchColors.surfaceRaised, true: OrchColors.accent }}
              thumbColor={OrchColors.textPrimary}
            />
          </View>
        ) : null}

        <OrchPrimaryButton
          text={busy ? "Creating..." : "Create workspace"}
          icon={Codicons.NewFolder}
          loading={busy}
          enabled={!busy}
          onPress={submit}
        />
      </View>
    </OrchBottomSheetModal>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: OrchDimens.screenPadding,
    gap: OrchDimens.sectionGap,
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderRadius: OrchRadii.md,
    borderWidth: 1,
    borderColor: OrchGlass.cardBorder,
    backgroundColor: OrchColors.surfaceElevated,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  switchText: {
    flex: 1,
    gap: 2,
  },
  switchTitle: {
    fontFamily: OrchFonts.body,
    fontSize: 14,
    fontWeight: "600",
    color: OrchColors.textPrimary,
  },
  switchSub: {
    fontFamily: OrchFonts.body,
    fontSize: 12,
    color: OrchColors.textSecondary,
  },
});
