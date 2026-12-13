package com.orch.app.ui

import androidx.activity.BackEventCompat
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.orch.app.data.ArtifactState
import com.orch.app.ui.chat.ChatScreen
import com.orch.app.ui.components.ArtifactModalBottomSheet
import com.orch.app.ui.components.ArtifactPanelContent
import com.orch.app.ui.connectors.ConnectorsScreen
import com.orch.app.ui.sheets.AccountSheet
import com.orch.app.ui.sheets.AttachmentSheet
import com.orch.app.ui.sheets.FilesPanelContent
import com.orch.app.ui.sheets.FilesSheet
import com.orch.app.ui.sheets.ModelSheet
import com.orch.app.ui.sheets.NewProjectSheet
import com.orch.app.ui.sheets.ProjectPickerSheet
import com.orch.app.ui.sheets.TerminalPanelContent
import com.orch.app.ui.sheets.TerminalSheet
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMotion
import dev.chrisbanes.haze.HazeState
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

internal enum class Sheet { None, Attach, Projects, NewProject, Files, Terminal, Models, Account }

@Composable
internal fun DrawerHost(
    vm: OrchViewModel,
    userName: String?,
    userPhotoUrl: String?,
    onConnectorsScreen: Boolean,
    drawerHazeState: HazeState?,
    onNewChat: () -> Unit,
    onConnectors: () -> Unit,
    onOpen: (String) -> Unit,
    onAccount: () -> Unit
) {
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    val budget by remember(vm) {
        vm.budget.map { it.budget }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.budget.value.budget)
    val activeSessionId by remember(vm) {
        vm.chat.map { it.sessionId }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.chat.value.sessionId)
    val connectedCount by remember(vm) {
        vm.connectors.map { state -> state.items.count { it.connected } }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.connectors.value.items.count { it.connected })

    SessionsDrawer(
        projects = workspace.projects,
        projectsFailed = workspace.projectsFailed,
        sessions = workspace.sessions,
        hasMoreSessions = workspace.sessionsNextCursor != null,
        loadingMoreSessions = workspace.loadingMoreSessions,
        onLoadMoreSessions = vm.sessionsController::loadMoreSessions,
        loadFailed = workspace.sessionsFailed,
        onRetry = {
            vm.workspaceController.refreshProjects()
            vm.sessionsController.refreshSessions()
        },
        activeId = activeSessionId,
        userName = userName,
        userPhotoUrl = userPhotoUrl,
        budget = budget,
        onConnectorsScreen = onConnectorsScreen,
        connectedConnectorCount = connectedCount,
        onNewChat = onNewChat,
        onConnectors = onConnectors,
        onOpen = onOpen,
        onDelete = vm.chatController::deleteSession,
        onAccount = onAccount,
        drawerHazeState = drawerHazeState
    )
}

@Composable
internal fun ChatPaneHost(
    vm: OrchViewModel,
    isExpanded: Boolean,
    snackbarLift: Dp,
    onMenu: () -> Unit,
    onPickProject: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenTerminal: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onComposerClearanceChanged: (Dp) -> Unit
) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val attachments by vm.attachments.collectAsStateWithLifecycle()
    val modelUi by vm.modelUi.collectAsStateWithLifecycle()
    val sessions by remember(vm) {
        vm.workspace.map { it.sessions }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.workspace.value.sessions)
    val connectorIcons by remember(vm) {
        vm.connectors.map { state ->
            state.items.mapNotNull { item ->
                item.definition.logo?.trim()?.takeIf { it.isNotEmpty() }?.let {
                    item.definition.slug.lowercase() to it
                }
            }.toMap()
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = emptyMap())

    val title = remember(sessions, chat.sessionId) {
        sessions.firstOrNull { it.id == chat.sessionId }?.title ?: "New chat"
    }

    ChatScreen(
        title = title,
        chat = chat,
        attachments = attachments,
        models = modelUi.models,
        selectedModelId = modelUi.selectedModelId,
        connectorIcons = connectorIcons,
        snackbarLift = snackbarLift,
        showMenuButton = !isExpanded,
        onMenu = onMenu,
        onPickProject = onPickProject,
        onOpenExplorer = onOpenExplorer,
        onOpenTerminal = onOpenTerminal,
        onSend = vm.chatController::send,
        onStop = vm.chatController::stop,
        onAttach = onAttach,
        onPickModel = onPickModel,
        onRemoveAttachment = vm.chatController::removeAttachment,
        onOpenFile = vm.workspaceController::openFile,
        onOpenDiff = vm.workspaceController::openDiff,
        onLoadEarlier = vm.chatController::loadEarlier,
        onRetryLoad = { vm.chatController.openSession(chat.sessionId, force = true) },
        loadUpload = vm.workspaceController::loadUploadFile,
        loadDiff = vm.workspaceController::loadDiffDocument,
        onStartDictation = vm.chatController::startDictation,
        onPushDictationPcm = vm.chatController::pushDictationPcm,
        onStopDictation = vm.chatController::stopDictation,
        onCancelDictation = vm.chatController::cancelDictation,
        onSearchFiles = vm.workspaceController::searchWorkspaceFiles,
        onNotify = vm::emitNotice,
        onComposerClearanceChanged = onComposerClearanceChanged
    )
}

@Composable
internal fun DockedInspectorHost(
    vm: OrchViewModel,
    sheet: Sheet,
    onDismissSheet: () -> Unit
) {
    val artifactUi by vm.artifactUi.collectAsStateWithLifecycle()
    val hasDockedInspector = artifactUi.state !is ArtifactState.Hidden ||
        sheet == Sheet.Files ||
        sheet == Sheet.Terminal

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

    VerticalDivider(
        thickness = OrchDimens.DividerThickness,
        color = OrchGlass.DividerColor
    )
    Box(
        modifier = Modifier
            .width(OrchDimens.SupportingPaneWidth)
            .fillMaxHeight()
            .background(MaterialTheme.colorScheme.background)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding()
    ) {
        when {
            artifactUi.state !is ArtifactState.Hidden -> {
                ArtifactPanelContent(
                    state = artifactUi.state,
                    saving = artifactUi.saving,
                    onSave = vm.workspaceController::saveArtifact,
                    onOpenFile = vm.workspaceController::openFile,
                    onDismiss = vm.workspaceController::closeArtifact
                )
            }
            sheet == Sheet.Files -> {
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
            sheet == Sheet.Terminal -> {
                val terminal by vm.terminalState.collectAsStateWithLifecycle()
                TerminalPanelContent(
                    repoName = workspaceMeta.first,
                    workspace = workspaceMeta.second,
                    terminal = terminal,
                    onConnect = vm.workspaceController::connectTerminal,
                    onInput = vm.workspaceController::sendTerminalInput,
                    onClear = vm.workspaceController::clearTerminal,
                    onDisconnect = vm.workspaceController::disconnectTerminal,
                    onDismiss = onDismissSheet
                )
            }
        }
    }
}

@Composable
internal fun SheetsHost(
    vm: OrchViewModel,
    isExpanded: Boolean,
    sheet: Sheet,
    userName: String?,
    userEmail: String?,
    userPhotoUrl: String?,
    onSheetChange: (Sheet) -> Unit,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onSignOut: () -> Unit
) {
    when (sheet) {
        Sheet.None -> Unit
        Sheet.Projects -> {
            val projectsState by remember(vm) {
                vm.workspace.map { it.projects to it.deletingProjectId }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(initialValue = vm.workspace.value.projects to vm.workspace.value.deletingProjectId)
            val chatProjectState by remember(vm) {
                vm.chat.map { it.project?.id to it.projectLocked }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(initialValue = vm.chat.value.project?.id to vm.chat.value.projectLocked)
            ProjectPickerSheet(
                projects = projectsState.first,
                activeProjectId = chatProjectState.first,
                deletingProjectId = projectsState.second,
                startsNewChat = chatProjectState.second,
                onSelectProject = { projectId ->
                    if (projectId != chatProjectState.first) {
                        vm.workspaceController.selectProject(projectId)
                    }
                    onSheetChange(Sheet.None)
                },
                onDeleteProject = vm.workspaceController::deleteProject,
                onNewProject = {
                    vm.workspaceController.clearProjectError()
                    onSheetChange(Sheet.NewProject)
                },
                onDismiss = { onSheetChange(Sheet.None) }
            )
        }
        Sheet.NewProject -> {
            val workspace by vm.workspace.collectAsStateWithLifecycle()
            NewProjectSheet(
                projectBusy = workspace.projectBusy,
                projectError = workspace.projectError,
                onCreateProject = { name, path, repoUrl ->
                    vm.workspaceController.createProject(name, path, repoUrl) {
                        if (sheet == Sheet.NewProject) onSheetChange(Sheet.None)
                    }
                },
                onClearError = vm.workspaceController::clearProjectError,
                onDismiss = { onSheetChange(Sheet.None) }
            )
        }
        Sheet.Attach -> AttachmentSheet(
            onPickImages = onPickImages,
            onPickFiles = onPickFiles,
            onDismiss = { onSheetChange(Sheet.None) }
        )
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
                onRetryBudget = vm::refreshBudget,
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
        onOpenFile = vm.workspaceController::openFile,
        onDismiss = vm.workspaceController::closeArtifact
    )
}

@Composable
internal fun ConnectorsOverlayHost(
    visible: Boolean,
    vm: OrchViewModel,
    onBack: () -> Unit,
    launchOAuth: (String) -> Unit
) {
    val connectors by vm.connectors.collectAsStateWithLifecycle()
    ConnectorsOverlay(
        visible = visible,
        connectors = connectors,
        onBack = onBack,
        onRefresh = { vm.connectorsController.loadConnectors() },
        onConnect = { id -> vm.connectorsController.connectConnector(id, launchOAuth) },
        onDisconnect = vm.connectorsController::disconnectConnector
    )
}

@Composable
private fun ConnectorsOverlay(
    visible: Boolean,
    connectors: ConnectorsUi,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onConnect: (String) -> Unit,
    onDisconnect: (id: String, accountId: String) -> Unit
) {
    var backProgress by remember { mutableFloatStateOf(0f) }
    var swipeFromLeft by remember { mutableStateOf(true) }

    LaunchedEffect(visible) {
        if (visible) backProgress = 0f
    }

    PredictiveBackHandler(enabled = visible) { backEvents ->
        try {
            backEvents.collect { event ->
                backProgress = event.progress
                swipeFromLeft = event.swipeEdge == BackEventCompat.EDGE_LEFT
            }
            onBack()
        } catch (_: CancellationException) {
            backProgress = 0f
        }
    }

    AnimatedVisibility(
        visible = visible,
        enter = fadeIn(tween(220)) + slideInHorizontally(
            animationSpec = OrchMotion.GentleOffset,
            initialOffsetX = { full -> full / 5 }
        ),
        exit = fadeOut(tween(180)) + slideOutHorizontally(
            animationSpec = OrchMotion.GentleOffset,
            targetOffsetX = { full -> full / 5 }
        ),
        modifier = Modifier.fillMaxSize()
    ) {
        val cornerRadius = (backProgress * 28f).dp
        Box(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    val scale = 1f - (backProgress * 0.08f)
                    scaleX = scale
                    scaleY = scale
                    val dir = if (swipeFromLeft) 1f else -1f
                    translationX = dir * backProgress * size.width * 0.14f
                    alpha = 1f - (backProgress * 0.20f)
                }
                .then(
                    if (backProgress > 0.001f) {
                        Modifier.clip(RoundedCornerShape(cornerRadius))
                    } else {
                        Modifier
                    }
                )
                .background(MaterialTheme.colorScheme.background)
        ) {
            ConnectorsScreen(
                connectors = connectors,
                onBack = onBack,
                onRefresh = onRefresh,
                onConnect = onConnect,
                onDisconnect = onDisconnect
            )
        }
    }
}
