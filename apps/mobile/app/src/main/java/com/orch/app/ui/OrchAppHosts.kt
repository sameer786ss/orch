package com.orch.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.orch.app.chat.WorkRow
import com.orch.app.data.ArtifactState
import com.orch.app.ui.chat.ChatScreen
import com.orch.app.ui.chat.WorkPanelContent
import com.orch.app.ui.chat.WorkSheet
import com.orch.app.ui.components.ArtifactModalBottomSheet
import com.orch.app.ui.components.ArtifactPanelContent
import com.orch.app.ui.connectors.ConnectorsScreen
import com.orch.app.ui.sheets.AccountSheet
import com.orch.app.ui.sheets.AttachmentSheet
import com.orch.app.ui.sheets.FilesPanelContent
import com.orch.app.ui.sheets.FilesSheet
import com.orch.app.ui.sheets.ModelSheet
import com.orch.app.ui.sheets.NewWorkspaceSheet
import com.orch.app.ui.sheets.TerminalPanelContent
import com.orch.app.ui.sheets.TerminalSheet
import com.orch.app.ui.theme.OrchDimens
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

internal enum class Sheet { None, Attach, NewWorkspace, Work, Files, Terminal, Models, Account }

@Composable
internal fun HomeHost(
    vm: OrchViewModel,
    userName: String?,
    userEmail: String?,
    userPhotoUrl: String?,
    snackbarHostState: SnackbarHostState?,
    onNewChatInWorkspace: (workspaceUri: String) -> Unit,
    onNewWorkspace: () -> Unit,
    onConnectors: () -> Unit,
    onOpen: (String) -> Unit,
    onAccount: () -> Unit
) {
    val workspaceUi by vm.workspace.collectAsStateWithLifecycle()
    val activeThreadId by remember(vm) {
        vm.chat.map { it.threadId }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.chat.value.threadId)
    val connectedCount by remember(vm) {
        vm.connectors.map { state -> state.items.count { it.connected } }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.connectors.value.items.count { it.connected })

    HomeScreen(
        workspaces = workspaceUi.workspaces,
        workspacesFailed = workspaceUi.workspacesFailed,
        deletingWorkspaceUri = workspaceUi.deletingWorkspaceUri,
        sessions = workspaceUi.sessions,
        loadFailed = workspaceUi.sessionsFailed,
        onRetry = vm::retryBootstrapIfNeeded,
        activeId = activeThreadId,
        userName = userName,
        userEmail = userEmail,
        userPhotoUrl = userPhotoUrl,
        connectedConnectorCount = connectedCount,
        snackbarHostState = snackbarHostState,
        onNewChatInWorkspace = onNewChatInWorkspace,
        onNewWorkspace = onNewWorkspace,
        onDeleteWorkspace = vm.workspaceController::deleteWorkspace,
        onConnectors = onConnectors,
        onOpen = onOpen,
        onDeleteThread = vm.chatController::deleteThread,
        onAccount = onAccount
    )
}

@Composable
private fun rememberConnectorIcons(vm: OrchViewModel): Map<String, String> {
    val initialIcons = remember(vm) {
        vm.connectors.value.items.mapNotNull { item ->
            item.definition.logo?.trim()?.takeIf { it.isNotEmpty() }?.let {
                item.definition.slug.lowercase() to it
            }
        }.toMap()
    }
    val connectorIcons by remember(vm) {
        vm.connectors.map { state ->
            state.items.mapNotNull { item ->
                item.definition.logo?.trim()?.takeIf { it.isNotEmpty() }?.let {
                    item.definition.slug.lowercase() to it
                }
            }.toMap()
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = initialIcons)
    return connectorIcons
}

@Composable
internal fun ChatPaneHost(
    vm: OrchViewModel,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onOpenFiles: () -> Unit,
    onOpenTerminal: () -> Unit,
    onOpenWork: (WorkRow) -> Unit
) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val attachments by vm.attachments.collectAsStateWithLifecycle()
    val submittingInteractions by vm.chatController.submittingInteractions.collectAsStateWithLifecycle()
    val modelUi by vm.modelUi.collectAsStateWithLifecycle()
    val initialTitle = remember(vm) {
        val tid = vm.chat.value.threadId
        vm.workspace.value.sessions.firstOrNull { it.id == tid }?.title ?: "New chat"
    }
    val title by remember(vm) {
        combine(
            vm.workspace.map { it.sessions }.distinctUntilChanged(),
            vm.chat.map { it.threadId }.distinctUntilChanged(),
        ) { sessions, threadId ->
            sessions.firstOrNull { it.id == threadId }?.title ?: "New chat"
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = initialTitle)

    ChatScreen(
        title = title,
        chat = chat,
        attachments = attachments,
        submittingInteractions = submittingInteractions,
        models = modelUi.models,
        selectedModelId = modelUi.selectedModelId,
        snackbarHostState = snackbarHostState,
        onBack = onBack,
        onSend = vm.chatController::send,
        onStop = vm.chatController::stop,
        onAttach = onAttach,
        onPickModel = onPickModel,
        onOpenFiles = onOpenFiles,
        onOpenTerminal = onOpenTerminal,
        onOpenWork = onOpenWork,
        onApproveTool = vm.chatController::respondApproval,
        onRespondQuestion = vm.chatController::respondQuestion,
        onRemoveAttachment = vm.chatController::removeAttachment,
        onRetryLoad = { chat.threadId?.let { vm.chatController.openThread(it, force = true) } },
        onStartDictation = vm.chatController::startDictation,
        onPushDictationPcm = vm.chatController::pushDictationPcm,
        onStopDictation = vm.chatController::stopDictation,
        onCancelDictation = vm.chatController::cancelDictation,
        onSearchFiles = vm.workspaceController::searchWorkspaceFiles,
        onNotify = vm::emitNotice
    )
}

@Composable
internal fun DockedInspectorHost(
    vm: OrchViewModel,
    sheet: Sheet,
    selectedWorkKey: String?,
    onDismissSheet: () -> Unit
) {
    val artifactUi by vm.artifactUi.collectAsStateWithLifecycle()
    val activeWorkRow by remember(vm, selectedWorkKey) {
        vm.chat.map { state ->
            selectedWorkKey?.let { key -> state.rows.firstOrNull { it.key == key } as? WorkRow }
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(
        initialValue = selectedWorkKey?.let { key ->
            vm.chat.value.rows.firstOrNull { it.key == key } as? WorkRow
        }
    )
    val hasDockedInspector = artifactUi.state !is ArtifactState.Hidden ||
        sheet == Sheet.Files ||
        sheet == Sheet.Terminal ||
        (sheet == Sheet.Work && activeWorkRow != null)

    BackHandler(enabled = hasDockedInspector) {
        if (artifactUi.state !is ArtifactState.Hidden) {
            vm.workspaceController.closeArtifact()
        } else {
            onDismissSheet()
        }
    }

    if (!hasDockedInspector) return

    val workspaceMeta by remember(vm) {
        vm.chat.map { it.workspaceName to it.workspaceUri }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.chat.value.workspaceName to vm.chat.value.workspaceUri)

    VerticalDivider()
    val panelKey = when {
        artifactUi.state !is ArtifactState.Hidden -> "artifact"
        sheet == Sheet.Files -> "files"
        sheet == Sheet.Terminal -> "terminal"
        else -> "work"
    }

    Box(
        modifier = Modifier
            .width(OrchDimens.SupportingPaneWidth)
            .fillMaxHeight()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
    ) {
        AnimatedContent(
            targetState = panelKey,
            label = "dockedInspectorPanel"
        ) { target ->
            when (target) {
                "artifact" -> {
                    ArtifactPanelContent(
                        state = artifactUi.state,
                        saving = artifactUi.saving,
                        onSave = vm.workspaceController::saveArtifact,
                        onDismiss = vm.workspaceController::closeArtifact
                    )
                }
                "files" -> {
                    val files by vm.files.collectAsStateWithLifecycle()
                    FilesPanelContent(
                        repoName = workspaceMeta.first,
                        workspace = workspaceMeta.second,
                        files = files,
                        docked = true,
                        onBrowse = vm.workspaceController::browseFiles,
                        onNavigateUp = vm.workspaceController::browseUp,
                        onOpen = vm.workspaceController::openFile,
                        onDismiss = onDismissSheet
                    )
                }
                "terminal" -> {
                    val terminal by vm.terminalState.collectAsStateWithLifecycle()
                    TerminalPanelContent(
                        repoName = workspaceMeta.first,
                        workspace = workspaceMeta.second,
                        terminal = terminal,
                        onConnect = vm.workspaceController::connectTerminal,
                        onResize = vm.workspaceController::resizeTerminal,
                        onInput = vm.workspaceController::sendTerminalInput,
                        onClear = vm.workspaceController::clearTerminal,
                        onDisconnect = vm.workspaceController::disconnectTerminal,
                        onDismiss = onDismissSheet
                    )
                }
                else -> {
                    val workRow = activeWorkRow ?: return@AnimatedContent
                    WorkPanelContent(
                        row = workRow,
                        connectorIcons = rememberConnectorIcons(vm),
                        docked = true,
                        onOpenFile = vm.workspaceController::openFile,
                        onDismiss = onDismissSheet
                    )
                }
            }
        }
    }
}

@Composable
internal fun SheetsHost(
    vm: OrchViewModel,
    isExpanded: Boolean,
    sheet: Sheet,
    selectedWorkKey: String?,
    userName: String?,
    userEmail: String?,
    userPhotoUrl: String?,
    onSheetChange: (Sheet) -> Unit,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onWorkspaceCreated: () -> Unit,
    onSignOut: () -> Unit
) {
    when (sheet) {
        Sheet.None -> Unit
        Sheet.NewWorkspace -> {
            val workspace by vm.workspace.collectAsStateWithLifecycle()
            NewWorkspaceSheet(
                workspaceBusy = workspace.workspaceBusy,
                workspaceError = workspace.workspaceError,
                onCreateWorkspace = { label, repoUrl, initGit ->
                    vm.workspaceController.createWorkspace(label, repoUrl, initGit) {
                        onSheetChange(Sheet.None)
                        onWorkspaceCreated()
                    }
                },
                onClearError = vm.workspaceController::clearWorkspaceError,
                onDismiss = {
                    vm.workspaceController.cancelCreateWorkspace()
                    onSheetChange(Sheet.None)
                }
            )
        }
        Sheet.Attach -> AttachmentSheet(
            onPickImages = onPickImages,
            onPickFiles = onPickFiles,
            onDismiss = { onSheetChange(Sheet.None) }
        )
        Sheet.Work -> {
            if (!isExpanded) {
                val activeWorkRow by remember(vm, selectedWorkKey) {
                    vm.chat.map { state ->
                        selectedWorkKey?.let { key -> state.rows.firstOrNull { it.key == key } as? WorkRow }
                    }.distinctUntilChanged()
                }.collectAsStateWithLifecycle(
                    initialValue = selectedWorkKey?.let { key ->
                        vm.chat.value.rows.firstOrNull { it.key == key } as? WorkRow
                    }
                )
                val workRow = activeWorkRow
                if (workRow != null) {
                    WorkSheet(
                        row = workRow,
                        connectorIcons = rememberConnectorIcons(vm),
                        onOpenFile = vm.workspaceController::openFile,
                        onDismiss = { onSheetChange(Sheet.None) }
                    )
                } else {
                    LaunchedEffect(Unit) {
                        onSheetChange(Sheet.None)
                    }
                }
            }
        }
        Sheet.Files -> {
            if (!isExpanded) {
                val workspaceMeta by remember(vm) {
                    vm.chat.map { it.workspaceName to it.workspaceUri }.distinctUntilChanged()
                }.collectAsStateWithLifecycle(initialValue = vm.chat.value.workspaceName to vm.chat.value.workspaceUri)
                val files by vm.files.collectAsStateWithLifecycle()
                FilesSheet(
                    repoName = workspaceMeta.first,
                    workspace = workspaceMeta.second,
                    files = files,
                    onBrowse = vm.workspaceController::browseFiles,
                    onNavigateUp = vm.workspaceController::browseUp,
                    onOpen = vm.workspaceController::openFile,
                    onDismiss = { onSheetChange(Sheet.None) }
                )
            }
        }
        Sheet.Terminal -> {
            if (!isExpanded) {
                val workspaceMeta by remember(vm) {
                    vm.chat.map { it.workspaceName to it.workspaceUri }.distinctUntilChanged()
                }.collectAsStateWithLifecycle(initialValue = vm.chat.value.workspaceName to vm.chat.value.workspaceUri)
                val terminal by vm.terminalState.collectAsStateWithLifecycle()
                TerminalSheet(
                    repoName = workspaceMeta.first,
                    workspace = workspaceMeta.second,
                    terminal = terminal,
                    onConnect = vm.workspaceController::connectTerminal,
                    onResize = vm.workspaceController::resizeTerminal,
                    onInput = vm.workspaceController::sendTerminalInput,
                    onClear = vm.workspaceController::clearTerminal,
                    onDisconnect = vm.workspaceController::disconnectTerminal,
                    onDismiss = { onSheetChange(Sheet.None) }
                )
            }
        }
        Sheet.Models -> {
            val modelUi by vm.modelUi.collectAsStateWithLifecycle()
            ModelSheet(
                models = modelUi.models,
                selectedId = modelUi.selectedModelId,
                thinkingEffort = modelUi.thinkingEffort,
                onSelectModel = vm.chatController::selectModel,
                onSelectThinkingEffort = vm.chatController::selectThinkingEffort,
                onDismiss = { onSheetChange(Sheet.None) }
            )
        }
        Sheet.Account -> {
            val budgetUi by vm.budget.collectAsStateWithLifecycle()
            AccountSheet(
                name = userName,
                email = userEmail,
                photoUrl = userPhotoUrl,
                budgetUi = budgetUi,
                onRetryBudget = vm::retryBudgetOrBootstrap,
                onSignOut = onSignOut,
                onDismiss = { onSheetChange(Sheet.None) }
            )
        }
    }
}

@Composable
internal fun ArtifactModalHost(vm: OrchViewModel) {
    val artifactUi by vm.artifactUi.collectAsStateWithLifecycle()
    ArtifactModalBottomSheet(
        state = artifactUi.state,
        saving = artifactUi.saving,
        onSave = vm.workspaceController::saveArtifact,
        onDismiss = vm.workspaceController::closeArtifact
    )
}

@Composable
internal fun ConnectorsOverlayHost(
    visible: Boolean,
    vm: OrchViewModel,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    launchOAuth: (String) -> Unit
) {
    val connectors by vm.connectors.collectAsStateWithLifecycle()
    ConnectorsOverlay(
        visible = visible,
        connectors = connectors,
        snackbarHostState = snackbarHostState,
        onBack = onBack,
        onRefresh = { vm.connectorsController.loadConnectors(force = true) },
        onConnect = { id -> vm.connectorsController.connectConnector(id, launchOAuth) },
        onDisconnect = vm.connectorsController::disconnectConnector
    )
}

@Composable
private fun ConnectorsOverlay(
    visible: Boolean,
    connectors: ConnectorsUi,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onConnect: (String) -> Unit,
    onDisconnect: (id: String, accountId: String) -> Unit
) {
    BackHandler(enabled = visible, onBack = onBack)

    AnimatedVisibility(
        visible = visible,
        modifier = Modifier.fillMaxSize()
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
        ) {
            ConnectorsScreen(
                connectors = connectors,
                snackbarHostState = snackbarHostState,
                onBack = onBack,
                onRefresh = onRefresh,
                onConnect = onConnect,
                onDisconnect = onDisconnect
            )
        }
    }
}
