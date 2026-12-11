package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.activity.BackEventCompat
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalDrawerSheet
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.PermanentDrawerSheet
import androidx.compose.material3.PermanentNavigationDrawer
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.VerticalDivider
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.ArtifactState
import com.orch.app.data.AuthManager
import com.orch.app.ui.chat.ChatScreen
import com.orch.app.ui.components.ArtifactModalBottomSheet
import com.orch.app.ui.components.ArtifactPanelContent
import com.orch.app.ui.components.OrchSnackbarHost
import com.orch.app.ui.components.openOAuthBrowser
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
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.drawerEndBorder
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import io.sentry.Sentry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

private enum class Sheet { None, Attach, Projects, NewProject, Files, Terminal, Models, Account }
private enum class AppScreen { Chat, Connectors }

@Composable
fun OrchApp(
    authManager: AuthManager,
    userScope: UserScope,
    userId: String,
    userName: String?,
    userEmail: String?,
    userPhotoUrl: String?,
    deepLinks: Flow<Uri>
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val application = context.applicationContext as Application
    val vm: OrchViewModel = viewModel(
        viewModelStoreOwner = userScope,
        key = userId,
        factory = remember(application, authManager) { OrchViewModel.factory(application, authManager) }
    )
    val adaptive = LocalOrchAdaptiveInfo.current
    val isExpanded = adaptive.isExpandedLayout
    val scope = rememberCoroutineScope()
    val drawerState = rememberDrawerState(DrawerValue.Closed)
    val drawerHazeState = rememberHazeState()
    val snackbar = remember { SnackbarHostState() }
    var sheet by rememberSaveable { mutableStateOf(Sheet.None) }
    var screen by rememberSaveable { mutableStateOf(AppScreen.Chat) }
    var composerClearanceDp by remember { mutableStateOf(120.dp) }
    var snackbarHeightPx by remember { mutableIntStateOf(0) }

    val launchOAuth: (String) -> Unit = remember(context, vm) {
        { url ->
            runCatching {
                openOAuthBrowser(context, url)
            }.onFailure {
                Sentry.captureException(it)
                vm.emitNotice("Unable to open browser.")
            }
        }
    }

    LaunchedEffect(vm) { vm.notices.collectLatest { snackbar.showSnackbar(it) } }
    LaunchedEffect(deepLinks, vm) {
        deepLinks.collect { uri -> vm.onOAuthRedirect(uri) }
    }

    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) {
        vm.chatController.addAttachments(it)
    }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        vm.chatController.addAttachments(it)
    }

    BackHandler(enabled = !isExpanded && drawerState.isOpen) {
        scope.launch { drawerState.close() }
    }

    val closeDrawerIfCompact = {
        if (!isExpanded) {
            scope.launch { drawerState.close() }
        }
    }

    val drawerContent: @Composable () -> Unit = {
        DrawerHost(
            vm = vm,
            userName = userName,
            userPhotoUrl = userPhotoUrl,
            onConnectorsScreen = screen == AppScreen.Connectors,
            drawerHazeState = if (isExpanded) null else drawerHazeState,
            onNewProject = {
                screen = AppScreen.Chat
                vm.workspaceController.clearProjectError()
                closeDrawerIfCompact()
                sheet = Sheet.NewProject
            },
            onSelectProject = { projectId ->
                vm.workspaceController.selectProject(projectId)
                screen = AppScreen.Chat
                closeDrawerIfCompact()
            },
            onNewChatInProject = { projectId ->
                vm.chatController.newChat(projectId = projectId)
                screen = AppScreen.Chat
                closeDrawerIfCompact()
            },
            onConnectors = {
                screen = AppScreen.Connectors
                closeDrawerIfCompact()
            },
            onOpen = { sessionId ->
                vm.chatController.openSession(sessionId)
                screen = AppScreen.Chat
                closeDrawerIfCompact()
            },
            onAccount = {
                closeDrawerIfCompact()
                sheet = Sheet.Account
            }
        )
    }

    val snackbarLift = if (snackbar.currentSnackbarData != null && snackbarHeightPx > 0) {
        with(density) { snackbarHeightPx.toDp() } + 8.dp
    } else {
        0.dp
    }

    val mainBody: @Composable () -> Unit = {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .then(if (isExpanded) Modifier else Modifier.hazeSource(state = drawerHazeState))
        ) {
            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                ChatPaneHost(
                    vm = vm,
                    isExpanded = isExpanded,
                    snackbarLift = snackbarLift,
                    onMenu = { scope.launch { drawerState.open() } },
                    onPickProject = { sheet = Sheet.Projects },
                    onOpenExplorer = {
                        if (isExpanded) {
                            val wasFiles = vm.artifactUi.value.state is ArtifactState.Hidden && sheet == Sheet.Files
                            vm.workspaceController.closeArtifact()
                            sheet = if (wasFiles) Sheet.None else Sheet.Files
                        } else {
                            sheet = Sheet.Files
                        }
                    },
                    onOpenTerminal = {
                        if (isExpanded) {
                            val wasTerminal = vm.artifactUi.value.state is ArtifactState.Hidden && sheet == Sheet.Terminal
                            vm.workspaceController.closeArtifact()
                            sheet = if (wasTerminal) Sheet.None else Sheet.Terminal
                        } else {
                            sheet = Sheet.Terminal
                        }
                    },
                    onAttach = { sheet = Sheet.Attach },
                    onPickModel = { sheet = Sheet.Models },
                    onComposerClearanceChanged = { composerClearanceDp = it }
                )

                ConnectorsOverlayHost(
                    visible = screen == AppScreen.Connectors,
                    vm = vm,
                    onBack = { screen = AppScreen.Chat },
                    launchOAuth = launchOAuth
                )
            }

            if (isExpanded) {
                DockedInspectorHost(
                    vm = vm,
                    sheet = sheet,
                    onDismissSheet = { sheet = Sheet.None }
                )
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        if (isExpanded) {
            PermanentNavigationDrawer(
                drawerContent = {
                    PermanentDrawerSheet(
                        drawerContainerColor = MaterialTheme.colorScheme.background,
                        windowInsets = WindowInsets(0),
                        modifier = Modifier.width(OrchDimens.PermanentDrawerWidth)
                    ) {
                        Row(modifier = Modifier.fillMaxSize()) {
                            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                                drawerContent()
                            }
                            VerticalDivider(
                                thickness = OrchDimens.DividerThickness,
                                color = OrchGlass.DividerColor
                            )
                        }
                    }
                }
            ) {
                mainBody()
            }
        } else {
            val drawerShape = RoundedCornerShape(
                topEnd = OrchDimens.DrawerCornerRadius,
                bottomEnd = OrchDimens.DrawerCornerRadius
            )
            ModalNavigationDrawer(
                drawerState = drawerState,
                gesturesEnabled = screen == AppScreen.Chat,
                scrimColor = MaterialTheme.colorScheme.background.copy(alpha = 0.45f),
                drawerContent = {
                    ModalDrawerSheet(
                        drawerContainerColor = Color.Transparent,
                        drawerShape = drawerShape,
                        windowInsets = WindowInsets(0),
                        modifier = Modifier.width(OrchDimens.ModalDrawerMaxWidth)
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .clip(drawerShape)
                                .drawerEndBorder(
                                    cornerRadius = OrchDimens.DrawerCornerRadius,
                                    border = OrchGlass.CardBorderHighlighted
                                )
                        ) {
                            drawerContent()
                        }
                    }
                }
            ) {
                mainBody()
            }
        }

        val snackbarModifier = if (screen == AppScreen.Chat) {
            Modifier
                .align(Alignment.BottomCenter)
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .padding(
                    start = OrchDimens.ScreenPadding,
                    end = OrchDimens.ScreenPadding,
                    bottom = composerClearanceDp + 8.dp
                )
        } else {
            Modifier
                .align(Alignment.BottomCenter)
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .navigationBarsPadding()
                .padding(horizontal = OrchDimens.ScreenPadding, vertical = 12.dp)
        }

        OrchSnackbarHost(
            hostState = snackbar,
            modifier = snackbarModifier.onSizeChanged { snackbarHeightPx = it.height }
        )
    }

    SheetsHost(
        vm = vm,
        isExpanded = isExpanded,
        sheet = sheet,
        userName = userName,
        userEmail = userEmail,
        userPhotoUrl = userPhotoUrl,
        onSheetChange = { sheet = it },
        onPickImages = {
            sheet = Sheet.None
            imagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        },
        onPickFiles = {
            sheet = Sheet.None
            filePicker.launch(arrayOf("*/*"))
        },
        onSignOut = {
            sheet = Sheet.None
            authManager.signOut()
        }
    )

    if (!isExpanded) {
        ArtifactModalHost(vm = vm)
    }
}

@Composable
private fun DrawerHost(
    vm: OrchViewModel,
    userName: String?,
    userPhotoUrl: String?,
    onConnectorsScreen: Boolean,
    drawerHazeState: HazeState?,
    onNewProject: () -> Unit,
    onSelectProject: (String?) -> Unit,
    onNewChatInProject: (String?) -> Unit,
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
        activeProjectId = workspace.activeProjectId,
        deletingProjectId = workspace.deletingProjectId,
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
        onNewProject = onNewProject,
        onSelectProject = onSelectProject,
        onNewChatInProject = onNewChatInProject,
        onDeleteProject = vm.workspaceController::deleteProject,
        onConnectors = onConnectors,
        onOpen = onOpen,
        onDelete = vm.chatController::deleteSession,
        onAccount = onAccount,
        drawerHazeState = drawerHazeState
    )
}

@Composable
private fun ChatPaneHost(
    vm: OrchViewModel,
    isExpanded: Boolean,
    snackbarLift: androidx.compose.ui.unit.Dp,
    onMenu: () -> Unit,
    onPickProject: () -> Unit,
    onOpenExplorer: () -> Unit,
    onOpenTerminal: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onComposerClearanceChanged: (androidx.compose.ui.unit.Dp) -> Unit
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
                item.definition.iconUrl?.trim()?.takeIf { it.isNotEmpty() }?.let {
                    item.definition.id.lowercase() to it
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
        loadBlob = vm.workspaceController::loadBlobFile,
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
private fun DockedInspectorHost(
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
                    onResize = vm.workspaceController::resizeTerminal,
                    onClear = vm.workspaceController::clearTerminal,
                    onDisconnect = vm.workspaceController::disconnectTerminal,
                    onDismiss = onDismissSheet
                )
            }
        }
    }
}

@Composable
private fun SheetsHost(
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
            val projects by remember(vm) {
                vm.workspace.map { it.projects }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(initialValue = vm.workspace.value.projects)
            val chatProjectState by remember(vm) {
                vm.chat.map { it.project?.id to it.projectLocked }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(initialValue = vm.chat.value.project?.id to vm.chat.value.projectLocked)
            ProjectPickerSheet(
                projects = projects,
                activeProjectId = chatProjectState.first,
                startsNewChat = chatProjectState.second,
                onSelectProject = { projectId ->
                    if (projectId != chatProjectState.first) {
                        vm.workspaceController.selectProject(projectId)
                    }
                    onSheetChange(Sheet.None)
                },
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
                    onResize = vm.workspaceController::resizeTerminal,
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
private fun ArtifactModalHost(vm: OrchViewModel) {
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
private fun ConnectorsOverlayHost(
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
        onRefresh = vm.connectorsController::loadConnectors,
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
