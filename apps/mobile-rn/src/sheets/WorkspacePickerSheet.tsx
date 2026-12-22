import type { WorkspaceRefDto } from "@orch/api-client";
import { CLOUD_DEFAULT_WORKSPACE, DEFAULT_WORKSPACE_LABEL } from "@orch/protocol";
import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { Codicon, CodiconLoading, Codicons } from "../components/Codicon";
import {
  OrchAlertDialog,
  OrchBanner,
  OrchBottomSheetModal,
  OrchPrimaryButton,
  OrchSelectableRow,
  OrchSheetHeader,
} from "../components/OrchPrimitives";
import { isScratchWorkspace, normalizeWorkspaceUri } from "../state/workspaceStore";
import { OrchColors, OrchDimens } from "../theme/tokens";

export function WorkspacePickerSheet({
  visible,
  workspaces,
  activeWorkspaceUri,
  deletingWorkspaceUri,
  startsNewChat,
  onSelectWorkspace,
  onDeleteWorkspace,
  onNewWorkspace,
  onDismiss,
}: {
  visible: boolean;
  workspaces: WorkspaceRefDto[];
  activeWorkspaceUri: string;
  deletingWorkspaceUri: string | null;
  startsNewChat: boolean;
  onSelectWorkspace: (workspaceUri: string | null) => void;
  onDeleteWorkspace: (workspaceUri: string) => void;
  onNewWorkspace: () => void;
  onDismiss: () => void;
}) {
  const [pendingDelete, setPendingDelete] = useState<WorkspaceRefDto | null>(null);
  const isDefaultSelected = isScratchWorkspace(activeWorkspaceUri);
  const normActive = normalizeWorkspaceUri(activeWorkspaceUri);
  const normDeleting = deletingWorkspaceUri ? normalizeWorkspaceUri(deletingWorkspaceUri) : null;

  const nonDefault = useMemo(
    () => workspaces.filter((w) => !isScratchWorkspace(w.workspaceUri)),
    [workspaces],
  );

  return (
    <>
      <OrchBottomSheetModal
        visible={visible}
        onDismiss={onDismiss}
        snapPoints={["62%", "88%"]}
        scrollable
      >
        <OrchSheetHeader
          title="Workspace"
          subtitle={
            nonDefault.length > 0
              ? "Switch workspace or hold to delete"
              : "Switch workspace or start a new one"
          }
          onClose={onDismiss}
        />

        <View style={styles.content}>
          {startsNewChat ? (
            <OrchBanner text="Choosing another workspace starts a new chat." />
          ) : null}

          <OrchSelectableRow
            title={DEFAULT_WORKSPACE_LABEL}
            subtitle={CLOUD_DEFAULT_WORKSPACE}
            selected={isDefaultSelected}
            enabled={deletingWorkspaceUri === null}
            onPress={() => {
              if (isDefaultSelected) onDismiss();
              else onSelectWorkspace(null);
            }}
            leading={
              <Codicon
                glyph={Codicons.Folder}
                size={18}
                color={isDefaultSelected ? OrchColors.glassHighlight : OrchColors.textSecondary}
              />
            }
          />

          {nonDefault.map((ws) => {
            const normUri = normalizeWorkspaceUri(ws.workspaceUri);
            const selected = normUri === normActive;
            const deleting = normUri === normDeleting;
            return (
              <OrchSelectableRow
                key={ws.workspaceUri}
                title={ws.label}
                subtitle={ws.repoUrl?.trim() || ws.workspaceUri}
                selected={selected}
                enabled={deletingWorkspaceUri === null}
                onPress={() => {
                  if (selected) onDismiss();
                  else onSelectWorkspace(ws.workspaceUri);
                }}
                onLongPress={() => setPendingDelete(ws)}
                leading={
                  <Codicon
                    glyph={Codicons.Folder}
                    size={18}
                    color={selected ? OrchColors.glassHighlight : OrchColors.textSecondary}
                  />
                }
                trailing={
                  deleting ? <CodiconLoading size={18} color={OrchColors.error} /> : undefined
                }
              />
            );
          })}

          <OrchPrimaryButton
            text="New workspace"
            icon={Codicons.NewFolder}
            enabled={deletingWorkspaceUri === null}
            onPress={onNewWorkspace}
            style={styles.newBtn}
          />
        </View>
      </OrchBottomSheetModal>

      <OrchAlertDialog
        visible={pendingDelete !== null}
        title="Delete workspace?"
        message={`This permanently deletes ${pendingDelete?.label ?? "this workspace"}, all its conversations, workspace policies, and its cloud sandbox. This can't be undone.`}
        confirmLabel="Delete"
        confirmColor={OrchColors.error}
        onDismiss={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) onDeleteWorkspace(pendingDelete.workspaceUri);
          setPendingDelete(null);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    padding: OrchDimens.screenPadding,
    gap: 8,
  },
  newBtn: {
    marginTop: 6,
  },
});
