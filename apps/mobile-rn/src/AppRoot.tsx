import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import type { AttachmentInputDto } from "@orch/api-client";
import { MAX_ATTACHMENT_SOURCE_BYTES, MAX_ATTACHMENT_TOTAL_BYTES } from "@orch/protocol";
import * as Sentry from "@sentry/react-native";
import { QueryClientProvider } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import * as Linking from "expo-linking";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import { AppState, BackHandler, StyleSheet, View } from "react-native";
import { Drawer } from "react-native-drawer-layout";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { useCloudEvents } from "./api/events";
import { useAuthStore } from "./auth/authStore";
import type { PendingAttachment } from "./components/chat/Composer";
import { OrchCenteredShimmer, OrchSnackbar } from "./components/OrchPrimitives";
import { subscribeOpenThread } from "./notifications/handlers";
import { usePushNotifications } from "./notifications/push";
import { AuthScreen } from "./screens/AuthScreen";
import { ChatScreen } from "./screens/ChatScreen";
import { ConnectorsScreen } from "./screens/ConnectorsScreen";
import { SessionsDrawer } from "./screens/SessionsDrawer";
import { AccountSheet } from "./sheets/AccountSheet";
import { ArtifactPanelContent, ArtifactSheet } from "./sheets/ArtifactSheet";
import { AttachmentSheet } from "./sheets/AttachmentSheet";
import { FilesPanelContent, FilesSheet } from "./sheets/FilesSheet";
import { ModelSheet } from "./sheets/ModelSheet";
import { NewWorkspaceSheet } from "./sheets/NewWorkspaceSheet";
import { TerminalPanelContent, TerminalSheet } from "./sheets/TerminalSheet";
import { WorkspacePickerSheet } from "./sheets/WorkspacePickerSheet";
import { useArtifactStore } from "./state/artifactStore";
import { resolveThinkingEffort, useChatStore, useSelectedModel, useThreadsQuery } from "./state/chatStore";
import { handleConnectorsOAuthUrl, useConnectorsQuery } from "./state/connectorsStore";
import { useNoticeStore } from "./state/noticeStore";
import { queryClient } from "./state/queryClient";
import {
  normalizeWorkspaceUri,
  useBootstrapQuery,
  useBudgetQuery,
  useCreateWorkspaceMutation,
  useDeleteWorkspaceMutation,
  useWorkspaceSelection,
  useWorkspacesQuery,
  warmWorkspaceInBackground,
} from "./state/workspaceStore";
import { OrchThemeProvider, useOrchAdaptive } from "./theme/OrchTheme";
import { OrchColors, OrchDimens, OrchGlass } from "./theme/tokens";

type ActiveSheet =
  | "none"
  | "attach"
  | "workspaces"
  | "newWorkspace"
  | "files"
  | "terminal"
  | "models"
  | "account";

type ActiveScreen = "chat" | "connectors";

function guessMimeFromName(name: string, fallback = "application/octet-stream"): string {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "pdf":
      return "application/pdf";
    case "json":
      return "application/json";
    case "md":
    case "markdown":
      return "text/markdown";
    case "txt":
    case "log":
      return "text/plain";
    default:
      return fallback;
  }
}

async function encodeAttachments(
  items: PendingAttachment[],
  maxFileBytes: number,
  maxTotalBytes: number,
): Promise<AttachmentInputDto[]> {
  if (items.length === 0) return [];
  let totalBytes = 0;
  const out: AttachmentInputDto[] = [];
  for (const item of items) {
    const file = new File(item.uri);
    const size = item.sizeBytes || file.size || 0;
    if (size > maxFileBytes) {
      throw new Error(`${item.name} exceeds the file size limit.`);
    }
    totalBytes += size;
    if (totalBytes > maxTotalBytes) {
      throw new Error("Total attachment size exceeds the limit.");
    }
    const b64 = await file.base64();
    const mime = item.mime || guessMimeFromName(item.name);
    out.push({
      name: item.name,
      mime,
      dataUrl: `data:${mime};base64,${b64}`,
      sizeBytes: size,
    });
  }
  return out;
}

function WorkspaceShell() {
  const adaptive = useOrchAdaptive();
  const insets = useSafeAreaInsets();
  const isExpanded = adaptive.isExpandedLayout;

  const user = useAuthStore((s) => s.user);
  const signOut = useAuthStore((s) => s.signOut);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [screen, setScreen] = useState<ActiveScreen>("chat");
  const [sheet, setSheet] = useState<ActiveSheet>("none");
  const [dockedInspector, setDockedInspector] = useState<"none" | "files" | "terminal">("none");
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [deletingWorkspaceUri, setDeletingWorkspaceUri] = useState<string | null>(null);
  const [newWsError, setNewWsError] = useState<string | null>(null);
  const [isForeground, setIsForeground] = useState(AppState.currentState === "active");

  useCloudEvents(isForeground);
  usePushNotifications();

  const bootstrap = useBootstrapQuery();
  const budgetQuery = useBudgetQuery();
  const threadsQuery = useThreadsQuery();
  const workspacesQuery = useWorkspacesQuery();
  const connectorsQuery = useConnectorsQuery(true);
  const createWorkspace = useCreateWorkspaceMutation();
  const deleteWorkspace = useDeleteWorkspaceMutation();

  const currentThreadId = useChatStore((s) => s.currentThreadId);
  const thread = useChatStore((s) => s.thread);
  const thinkingLevel = useChatStore((s) => s.thinkingLevel);
  const newChat = useChatStore((s) => s.newChat);
  const selectThread = useChatStore((s) => s.selectThread);
  const sendPrompt = useChatStore((s) => s.send);
  const deleteThread = useChatStore((s) => s.deleteThread);
  const setModel = useChatStore((s) => s.setModel);
  const setThinkingLevel = useChatStore((s) => s.setThinkingLevel);

  const { models, selectedModel } = useSelectedModel();
  const selectedWorkspaceUri = useWorkspaceSelection((s) => s.selectedWorkspaceUri);
  const selectedWorkspaceLabel = useWorkspaceSelection((s) => s.selectedWorkspaceLabel);
  const setSelectedWorkspace = useWorkspaceSelection((s) => s.setSelectedWorkspace);

  const artifactStatus = useArtifactStore((s) => s.state.status);
  const openArtifact = useArtifactStore((s) => s.openArtifact);
  const closeArtifact = useArtifactStore((s) => s.close);

  const notice = useNoticeStore((s) => s.current);
  const showNotice = useNoticeStore((s) => s.show);
  const dismissNotice = useNoticeStore((s) => s.dismiss);

  const effectiveWorkspaceUri = thread?.workspaceUri ?? selectedWorkspaceUri;
  const effectiveWorkspaceLabel = thread?.workspaceLabel ?? selectedWorkspaceLabel;

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      setIsForeground(next === "active");
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    return subscribeOpenThread((threadId) => {
      setScreen("chat");
      setDrawerOpen(false);
      void selectThread(threadId);
    });
  }, [selectThread]);

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (artifactStatus !== "hidden") {
        closeArtifact();
        return true;
      }
      if (sheet !== "none") {
        setSheet("none");
        return true;
      }
      if (screen === "connectors") {
        setScreen("chat");
        return true;
      }
      if (!isExpanded && drawerOpen) {
        setDrawerOpen(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [artifactStatus, closeArtifact, drawerOpen, isExpanded, screen, sheet]);

  const limits = bootstrap.data?.limits;
  const maxFileBytes = limits?.maxAttachmentFileBytes ?? MAX_ATTACHMENT_SOURCE_BYTES;
  const maxTotalBytes = limits?.maxAttachmentTotalBytes ?? MAX_ATTACHMENT_TOTAL_BYTES;
  const imageExts = new Set((limits?.imageExtensions ?? ["png", "jpg", "jpeg", "webp", "gif"]).map((x) => x.toLowerCase()));

  const addPickedAssets = useCallback(
    (incoming: PendingAttachment[]) => {
      setAttachments((prev) => {
        const next = [...prev];
        let total = next.reduce((acc, a) => acc + a.sizeBytes, 0);
        for (const item of incoming) {
          if (item.sizeBytes > maxFileBytes) {
            showNotice(`${item.name} exceeds the file size limit.`);
            continue;
          }
          if (total + item.sizeBytes > maxTotalBytes) {
            showNotice("Total attachment size limit reached.");
            break;
          }
          total += item.sizeBytes;
          next.push(item);
        }
        return next;
      });
    },
    [maxFileBytes, maxTotalBytes, showNotice],
  );

  const handlePickImages = async () => {
    setSheet("none");
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: true,
      quality: 1,
    });
    if (res.canceled) return;
    const mapped: PendingAttachment[] = res.assets.map((asset, idx) => {
      const name = asset.fileName || `image_${Date.now()}_${idx}.jpg`;
      const file = new File(asset.uri);
      return {
        id: `${asset.uri}_${Date.now()}_${idx}`,
        uri: asset.uri,
        name,
        mime: asset.mimeType || guessMimeFromName(name, "image/jpeg"),
        sizeBytes: asset.fileSize ?? file.size ?? 0,
        isImage: true,
      };
    });
    addPickedAssets(mapped);
  };

  const handlePickFiles = async () => {
    setSheet("none");
    const res = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
    });
    if (res.canceled) return;
    const mapped: PendingAttachment[] = res.assets.map((asset, idx) => {
      const ext = asset.name.split(".").pop()?.toLowerCase() ?? "";
      const mime = asset.mimeType || guessMimeFromName(asset.name);
      const isImage = imageExts.has(ext) || mime.startsWith("image/");
      const file = new File(asset.uri);
      return {
        id: `${asset.uri}_${Date.now()}_${idx}`,
        uri: asset.uri,
        name: asset.name,
        mime,
        sizeBytes: asset.size ?? file.size ?? 0,
        isImage,
      };
    });
    addPickedAssets(mapped);
  };

  const handleSend = async (text: string) => {
    const pending = attachments;
    const encoded = await encodeAttachments(pending, maxFileBytes, maxTotalBytes);
    setAttachments([]);
    try {
      await sendPrompt({ text, attachments: encoded });
    } catch (err) {
      setAttachments(pending);
      showNotice(err instanceof Error ? err.message : "Failed to send message");
      throw err;
    }
  };

  const handleOpenFile = (path: string) => {
    if (!isExpanded && sheet === "files") {
      setSheet("none");
    }
    void openArtifact(effectiveWorkspaceUri, path);
  };

  const connectedCount = (connectorsQuery.data ?? []).filter((c) => c.connected).length;
  const workspaces = workspacesQuery.data ?? bootstrap.data?.workspaces ?? [];
  const sessions = threadsQuery.data ?? bootstrap.data?.threads ?? [];

  const renderDrawer = () => (
    <SessionsDrawer
      sessions={sessions}
      activeThreadId={currentThreadId}
      workspacesFailed={workspacesQuery.isError}
      loadFailed={threadsQuery.isError}
      userName={user?.displayName || user?.email || null}
      userPhotoUrl={user?.photoUrl ?? null}
      budget={budgetQuery.data ?? null}
      onConnectorsScreen={screen === "connectors"}
      connectedConnectorCount={connectedCount}
      onRetry={() => {
        void bootstrap.refetch();
        void threadsQuery.refetch();
        void workspacesQuery.refetch();
      }}
      onNewChat={() => {
        newChat();
        setAttachments([]);
        setScreen("chat");
        if (!isExpanded) setDrawerOpen(false);
      }}
      onConnectors={() => {
        setScreen("connectors");
        if (!isExpanded) setDrawerOpen(false);
      }}
      onOpenThread={(id) => {
        setScreen("chat");
        setAttachments([]);
        if (!isExpanded) setDrawerOpen(false);
        void selectThread(id);
      }}
      onDeleteThread={(id) => {
        void deleteThread(id).catch((err) => {
          showNotice(err instanceof Error ? err.message : "Failed to delete chat");
        });
      }}
      onAccount={() => {
        if (!isExpanded) setDrawerOpen(false);
        setSheet("account");
      }}
    />
  );

  const showDockedArtifact = isExpanded && artifactStatus !== "hidden";
  const showDockedInspector = isExpanded && (showDockedArtifact || dockedInspector !== "none");

  return (
    <View style={styles.shell}>
      <Drawer
        open={isExpanded || drawerOpen}
        onOpen={() => setDrawerOpen(true)}
        onClose={() => setDrawerOpen(false)}
        drawerType={isExpanded ? "permanent" : "front"}
        swipeEnabled={!isExpanded}
        drawerStyle={{
          width: isExpanded
            ? OrchDimens.permanentDrawerWidth
            : Math.min(adaptive.width * 0.84, OrchDimens.modalDrawerMaxWidth),
          backgroundColor: OrchColors.obsidianDeep,
        }}
        overlayStyle={{ backgroundColor: "rgba(6, 6, 6, 0.65)" }}
        renderDrawerContent={renderDrawer}
      >
        <View style={styles.mainArea}>
          <View style={styles.primaryPane}>
            {screen === "connectors" ? (
              <ConnectorsScreen onBack={() => setScreen("chat")} />
            ) : (
              <ChatScreen
                isExpanded={isExpanded}
                limits={limits}
                selectedModel={selectedModel}
                attachments={attachments}
                onMenu={() => setDrawerOpen(true)}
                onPickWorkspace={() => setSheet("workspaces")}
                onOpenExplorer={() => {
                  if (isExpanded) {
                    closeArtifact();
                    setDockedInspector((cur) => (cur === "files" ? "none" : "files"));
                  } else {
                    setSheet("files");
                  }
                }}
                onOpenTerminal={() => {
                  if (isExpanded) {
                    closeArtifact();
                    setDockedInspector((cur) => (cur === "terminal" ? "none" : "terminal"));
                  } else {
                    setSheet("terminal");
                  }
                }}
                onPickModel={() => setSheet("models")}
                onOpenAttach={() => setSheet("attach")}
                onRemoveAttachment={(id) =>
                  setAttachments((prev) => prev.filter((a) => a.id !== id))
                }
                onSend={handleSend}
                onOpenFile={handleOpenFile}
                onNotice={showNotice}
              />
            )}
          </View>

          {showDockedInspector ? (
            <View
              style={[
                styles.dockedPane,
                {
                  width: OrchDimens.supportingPaneWidth,
                  paddingTop: insets.top,
                  paddingBottom: insets.bottom,
                },
              ]}
            >
              {showDockedArtifact ? (
                <ArtifactPanelContent onDismiss={closeArtifact} />
              ) : dockedInspector === "files" ? (
                <FilesPanelContent
                  repoName={effectiveWorkspaceLabel}
                  workspaceUri={effectiveWorkspaceUri}
                  onOpenFile={handleOpenFile}
                  onDismiss={() => setDockedInspector("none")}
                />
              ) : (
                <TerminalPanelContent
                  repoName={effectiveWorkspaceLabel}
                  workspaceUri={effectiveWorkspaceUri}
                  onDismiss={() => setDockedInspector("none")}
                />
              )}
            </View>
          ) : null}
        </View>
      </Drawer>

      <AttachmentSheet
        visible={sheet === "attach"}
        onPickImages={() => void handlePickImages()}
        onPickFiles={() => void handlePickFiles()}
        onDismiss={() => setSheet("none")}
      />

      <WorkspacePickerSheet
        visible={sheet === "workspaces"}
        workspaces={workspaces}
        activeWorkspaceUri={effectiveWorkspaceUri}
        deletingWorkspaceUri={deletingWorkspaceUri}
        startsNewChat={currentThreadId !== null}
        onSelectWorkspace={(uri) => {
          setSheet("none");
          const target = uri
            ? workspaces.find((w) => normalizeWorkspaceUri(w.workspaceUri) === normalizeWorkspaceUri(uri))
            : null;
          setSelectedWorkspace(target ? { workspaceUri: target.workspaceUri, label: target.label } : null);
          if (currentThreadId !== null) {
            newChat();
            setAttachments([]);
          }
          if (target) warmWorkspaceInBackground(target.workspaceUri);
        }}
        onDeleteWorkspace={(uri) => {
          setDeletingWorkspaceUri(uri);
          void deleteWorkspace
            .mutateAsync(uri)
            .then(() => {
              if (normalizeWorkspaceUri(thread?.workspaceUri) === normalizeWorkspaceUri(uri)) {
                newChat();
              }
            })
            .catch((err) => {
              showNotice(err instanceof Error ? err.message : "Failed to delete workspace");
            })
            .finally(() => setDeletingWorkspaceUri(null));
        }}
        onNewWorkspace={() => {
          setNewWsError(null);
          setSheet("newWorkspace");
        }}
        onDismiss={() => setSheet("none")}
      />

      <NewWorkspaceSheet
        visible={sheet === "newWorkspace"}
        busy={createWorkspace.isPending}
        error={newWsError}
        onClearError={() => setNewWsError(null)}
        onCreateWorkspace={(label, repoUrl, initGit) => {
          setNewWsError(null);
          void createWorkspace
            .mutateAsync({ label, repoUrl, initGit })
            .then((ws) => {
              setSelectedWorkspace({ workspaceUri: ws.workspaceUri, label: ws.label });
              warmWorkspaceInBackground(ws.workspaceUri);
              if (currentThreadId !== null) {
                newChat();
                setAttachments([]);
              }
              setSheet("none");
            })
            .catch((err) => {
              setNewWsError(err instanceof Error ? err.message : "Failed to create workspace");
            });
        }}
        onDismiss={() => setSheet("none")}
      />

      <FilesSheet
        visible={!isExpanded && sheet === "files"}
        repoName={effectiveWorkspaceLabel}
        workspaceUri={effectiveWorkspaceUri}
        onOpenFile={handleOpenFile}
        onDismiss={() => setSheet("none")}
      />

      <TerminalSheet
        visible={!isExpanded && sheet === "terminal"}
        repoName={effectiveWorkspaceLabel}
        workspaceUri={effectiveWorkspaceUri}
        onDismiss={() => setSheet("none")}
      />

      <ModelSheet
        visible={sheet === "models"}
        models={models}
        selectedId={selectedModel?.id ?? ""}
        thinkingEffort={thinkingLevel}
        onSelectModel={(id) => {
          setModel(id);
          const nextModel = models.find((m) => m.id === id);
          if (nextModel) {
            const resolved = resolveThinkingEffort(nextModel, thinkingLevel);
            if (resolved !== thinkingLevel) setThinkingLevel(resolved);
          }
        }}
        onSelectThinkingEffort={setThinkingLevel}
        onDismiss={() => setSheet("none")}
      />

      <AccountSheet
        visible={sheet === "account"}
        name={user?.displayName ?? null}
        email={user?.email ?? null}
        photoUrl={user?.photoUrl ?? null}
        budget={budgetQuery.data ?? null}
        budgetLoading={budgetQuery.isLoading || budgetQuery.isFetching}
        budgetError={budgetQuery.error instanceof Error ? budgetQuery.error.message : null}
        onRetryBudget={() => void budgetQuery.refetch()}
        onSignOut={() => {
          setSheet("none");
          void signOut();
        }}
        onDismiss={() => setSheet("none")}
      />

      {!isExpanded ? <ArtifactSheet /> : null}

      <OrchSnackbar
        message={notice?.message ?? null}
        bottomOffset={insets.bottom + 84}
        onDismiss={() => dismissNotice(notice?.id)}
      />
    </View>
  );
}

function RootNavigator() {
  const status = useAuthStore((s) => s.status);
  const signingIn = useAuthStore((s) => s.signingIn);
  const error = useAuthStore((s) => s.error);
  const initialize = useAuthStore((s) => s.initialize);
  const signInWithGoogle = useAuthStore((s) => s.signInWithGoogle);
  const handleCallbackUrl = useAuthStore((s) => s.handleCallbackUrl);

  useEffect(() => {
    const unsub = initialize();
    return unsub;
  }, [initialize]);

  useEffect(() => {
    if (status !== "loading") {
      void SplashScreen.hideAsync().catch(() => undefined);
    }
  }, [status]);

  useEffect(() => {
    const handleUrl = (url: string) => {
      if (url.includes("/auth/android-callback")) {
        void handleCallbackUrl(url);
      } else if (url.includes("/oauth/composio")) {
        void handleConnectorsOAuthUrl(url);
      }
    };

    void Linking.getInitialURL().then((url) => {
      if (url) handleUrl(url);
    });

    const sub = Linking.addEventListener("url", (event) => {
      handleUrl(event.url);
    });
    return () => sub.remove();
  }, [handleCallbackUrl]);

  if (status === "loading") {
    return (
      <View style={styles.splash}>
        <OrchCenteredShimmer />
      </View>
    );
  }

  if (status === "signedOut") {
    return (
      <AuthScreen
        isLoading={signingIn}
        errorMessage={error}
        onSignIn={() => void signInWithGoogle()}
      />
    );
  }

  return <WorkspaceShell />;
}

function AppRoot() {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <QueryClientProvider client={queryClient}>
            <BottomSheetModalProvider>
              <OrchThemeProvider>
                <StatusBar style="light" />
                <RootNavigator />
              </OrchThemeProvider>
            </BottomSheetModalProvider>
          </QueryClientProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default Sentry.wrap(AppRoot);

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: OrchColors.background,
  },
  splash: {
    flex: 1,
    backgroundColor: OrchColors.background,
    justifyContent: "center",
    alignItems: "center",
  },
  shell: {
    flex: 1,
    backgroundColor: OrchColors.background,
  },
  mainArea: {
    flex: 1,
    flexDirection: "row",
  },
  primaryPane: {
    flex: 1,
  },
  dockedPane: {
    borderLeftWidth: 1,
    borderLeftColor: OrchGlass.cardBorder,
    backgroundColor: OrchColors.background,
  },
});
