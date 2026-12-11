package com.orch.app.ui

import android.app.Application
import android.net.Uri
import android.widget.Toast
import androidx.activity.BackEventCompat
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.orch.app.data.ArtifactState
import com.orch.app.data.AuthManager
import com.orch.app.ui.chat.ChatScreen
import com.orch.app.ui.components.ArtifactModalBottomSheet
import com.orch.app.ui.components.ArtifactPanelContent
import com.orch.app.ui.components.openOAuthBrowser
import com.orch.app.ui.connectors.ConnectorsScreen
import com.orch.app.ui.sheets.AccountSheet
import com.orch.app.ui.sheets.AttachmentSheet
import com.orch.app.ui.sheets.FilesPanelContent
import com.orch.app.ui.sheets.FilesSheet
import com.orch.app.ui.sheets.ModelSheet
import com.orch.app.ui.sheets.NewProjectSheet
import com.orch.app.ui.sheets.TerminalPanelContent
import com.orch.app.ui.sheets.TerminalSheet
import com.orch.app.ui.theme.LocalOrchAdaptiveInfo
import com.orch.app.ui.theme.OrchBackground
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchMotion
import dev.chrisbanes.haze.hazeSource
import dev.chrisbanes.haze.rememberHazeState
import io.sentry.Sentry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

private enum class Sheet { None, Attach, NewProject, Files, Terminal, Models, Account }
private enum class AppScreen { Chat, Connectors }

@Composable
fun OrchApp(
    authManager: AuthManager,
    userScope: UserScope,
    userId: String,
    userName: String?,
    userEmail: String?,
    deepLinks: Flow<Uri>
) {
    val context = LocalContext.current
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

    val workspace by vm.workspace.collectAsStateWithLifecycle()
    val chat by vm.chat.collectAsStateWithLifecycle()
    val modelUi by vm.modelUi.collectAsStateWithLifecycle()
    val attachments by vm.attachments.collectAsStateWithLifecycle()
    val connectors by vm.connectors.collectAsStateWithLifecycle()
    val artifactUi by vm.artifactUi.collectAsStateWithLifecycle()

    val launchOAuth: (String) -> Unit = remember(context) {
        { url ->
            runCatching {
                openOAuthBrowser(context, url)
            }.onFailure {
                Sentry.captureException(it)
                Toast.makeText(context, "Unable to open browser.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    LaunchedEffect(vm) { vm.notices.collectLatest { snackbar.showSnackbar(it) } }
    LaunchedEffect(vm) {
        vm.saveResults.collect { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
    }
    LaunchedEffect(deepLinks, vm) {
        deepLinks.collect { uri -> vm.onOAuthRedirect(uri) }
    }

    val imagePicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia()) {
        vm.addAttachments(it)
    }
    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) {
        vm.addAttachments(it)
    }

    val title = remember(workspace.sessions, chat.sessionId) {
        workspace.sessions.firstOrNull { it.id == chat.sessionId }?.title ?: "New chat"
    }

    val drawerContent: @Composable () -> Unit = {
        SessionsDrawer(
            projects = workspace.projects,
            projectsFailed = workspace.projectsFailed,
            activeProjectId = workspace.activeProjectId,
            deletingProjectId = workspace.deletingProjectId,
            sessions = workspace.sessions,
            hasMoreSessions = workspace.sessionsNextCursor != null,
            loadingMoreSessions = workspace.loadingMoreSessions,
            onLoadMoreSessions = vm::loadMoreSessions,
            loadFailed = workspace.sessionsFailed,
            onRetry = {
                vm.refreshProjects()
                vm.refreshSessions()
            },
            activeId = chat.sessionId,
            userName = userName,
            onConnectorsScreen = screen == AppScreen.Connectors,
            connectedConnectorCount = connectors.items.count { it.connected },
            onNewProject = {
                screen = AppScreen.Chat
                vm.clearProjectError()
                if (!isExpanded) scope.launch { drawerState.close() }
                sheet = Sheet.NewProject
            },
            onSelectProject = { projectId ->
                vm.selectProject(projectId)
                screen = AppScreen.Chat
                if (!isExpanded) scope.launch { drawerState.close() }
            },
            onNewChatInProject = { projectId ->
                vm.newChat(projectId = projectId)
                screen = AppScreen.Chat
                if (!isExpanded) scope.launch { drawerState.close() }
            },
            onDeleteProject = vm::deleteProject,
            onConnectors = {
                screen = AppScreen.Connectors
                if (!isExpanded) scope.launch { drawerState.close() }
            },
            onOpen = {
                vm.openSession(it)
                screen = AppScreen.Chat
                if (!isExpanded) scope.launch { drawerState.close() }
            },
            onDelete = vm::deleteSession,
            onAccount = {
                if (!isExpanded) scope.launch { drawerState.close() }
                sheet = Sheet.Account
            },
            drawerHazeState = if (isExpanded) null else drawerHazeState
        )
    }

    val hasDockedInspector = isExpanded && (
        artifactUi.state !is ArtifactState.Hidden ||
            sheet == Sheet.Files ||
            sheet == Sheet.Terminal
        )

    val connectorIcons = remember(connectors.items) {
        connectors.items.mapNotNull { item ->
            item.definition.iconUrl?.trim()?.takeIf { it.isNotEmpty() }?.let {
                item.definition.id.lowercase() to it
            }
        }.toMap()
    }

    val mainBody: @Composable () -> Unit = {
        Row(
            modifier = Modifier
                .fillMaxSize()
                .then(if (isExpanded) Modifier else Modifier.hazeSource(state = drawerHazeState))
        ) {
            Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                ChatScreen(
                    title = title,
                    chat = chat,
                    attachments = attachments,
                    models = modelUi.models,
                    selectedModelId = modelUi.selectedModelId,
                    thinkingEffort = modelUi.thinkingEffort,
                    connectorIcons = connectorIcons,
                    snackbar = snackbar,
                    showMenuButton = !isExpanded,
                    onMenu = { scope.launch { drawerState.open() } },
                    onPickProject = {
                        vm.clearProjectError()
                        sheet = Sheet.NewProject
                    },
                    onOpenExplorer = {
                        sheet = if (isExpanded && sheet == Sheet.Files) Sheet.None else Sheet.Files
                    },
                    onOpenTerminal = {
                        sheet = if (isExpanded && sheet == Sheet.Terminal) Sheet.None else Sheet.Terminal
                    },
                    onSend = vm::send,
                    onStop = vm::stop,
                    onAttach = { sheet = Sheet.Attach },
                    onPickModel = { sheet = Sheet.Models },
                    onRemoveAttachment = vm::removeAttachment,
                    onOpenFile = vm::openFile,
                    onOpenDiff = vm::openDiff,
                    onLoadEarlier = vm::loadEarlier,
                    onRetryLoad = { vm.openSession(chat.sessionId, force = true) },
                    loadBlob = vm::loadBlobFile,
                    loadDiff = vm::loadDiffDocument,
                    onStartDictation = vm::startDictation,
                    onPushDictationPcm = vm::pushDictationPcm,
                    onStopDictation = vm::stopDictation,
                    onCancelDictation = vm::cancelDictation,
                    onSearchFiles = vm::searchWorkspaceFiles
                )

                ConnectorsOverlay(
                    visible = screen == AppScreen.Connectors,
                    connectors = connectors,
                    onBack = { screen = AppScreen.Chat },
                    onRefresh = vm::loadConnectors,
                    onConnect = { id -> vm.connectConnector(id, launchOAuth) },
                    onDisconnect = vm::disconnectConnector
                )
            }

            if (hasDockedInspector) {
                VerticalDivider(color = MaterialTheme.colorScheme.outline)
                Box(
                    modifier = Modifier
                        .width(OrchDimens.SupportingPaneWidth)
                        .fillMaxHeight()
                        .background(MaterialTheme.colorScheme.background)
                        .statusBarsPadding()
                        .navigationBarsPadding()
                ) {
                    when {
                        artifactUi.state !is ArtifactState.Hidden -> {
                            ArtifactPanelContent(
                                state = artifactUi.state,
                                saving = artifactUi.saving,
                                onSave = vm::saveArtifact,
                                onOpenFile = vm::openFile,
                                onDismiss = vm::closeArtifact
                            )
                        }
                        sheet == Sheet.Files -> {
                            val files by vm.files.collectAsStateWithLifecycle()
                            FilesPanelContent(
                                repoName = chat.workspaceName,
                                files = files,
                                docked = true,
                                onBrowse = vm::browseFiles,
                                onNavigateUp = vm::browseUp,
                                onOpen = vm::openFile,
                                onDismiss = { sheet = Sheet.None }
                            )
                        }
                        sheet == Sheet.Terminal -> {
                            val terminal by vm.terminalState.collectAsStateWithLifecycle()
                            TerminalPanelContent(
                                repoName = chat.workspaceName,
                                workspace = chat.workspaceUri,
                                terminal = terminal,
                                onConnect = vm::connectTerminal,
                                onInput = vm::sendTerminalInput,
                                onResize = vm::resizeTerminal,
                                onClear = vm::clearTerminal,
                                onDisconnect = vm::disconnectTerminal,
                                onDismiss = { sheet = Sheet.None }
                            )
                        }
                    }
                }
            }
        }
    }

    if (isExpanded) {
        PermanentNavigationDrawer(
            drawerContent = {
                PermanentDrawerSheet(
                    drawerContainerColor = OrchBackground,
                    windowInsets = WindowInsets(0),
                    modifier = Modifier.width(OrchDimens.PermanentDrawerWidth)
                ) {
                    Row(modifier = Modifier.fillMaxSize()) {
                        Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                            drawerContent()
                        }
                        VerticalDivider(color = OrchGlassHighlight.copy(alpha = 0.09f))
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
            scrimColor = OrchBackground.copy(alpha = 0.45f),
            drawerContent = {
                ModalDrawerSheet(
                    drawerContainerColor = Color.Transparent,
                    drawerShape = drawerShape,
                    windowInsets = WindowInsets(0),
                    modifier = Modifier.width(OrchDimens.ModalDrawerMaxWidth)
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxSize()
                            .clip(drawerShape)
                    ) {
                        Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                            drawerContent()
                        }
                        VerticalDivider(color = OrchGlassHighlight.copy(alpha = 0.16f))
                    }
                }
            }
        ) {
            mainBody()
        }
    }

    when (sheet) {
        Sheet.None -> Unit
        Sheet.NewProject -> NewProjectSheetHost(
            vm = vm,
            onDismiss = { sheet = Sheet.None }
        )
        Sheet.Attach -> AttachmentSheet(
            connectors = connectors,
            onPickImages = {
                sheet = Sheet.None
                imagePicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            },
            onPickFiles = {
                sheet = Sheet.None
                filePicker.launch(arrayOf("*/*"))
            },
            onManageConnectors = {
                sheet = Sheet.None
                screen = AppScreen.Connectors
            },
            onDismiss = { sheet = Sheet.None }
        )
        Sheet.Files -> {
            if (!isExpanded) {
                FilesSheetHost(
                    repoName = chat.workspaceName,
                    vm = vm,
                    onDismiss = { sheet = Sheet.None }
                )
            }
        }
        Sheet.Terminal -> {
            if (!isExpanded) {
                TerminalSheetHost(
                    repoName = chat.workspaceName,
                    workspace = chat.workspaceUri,
                    vm = vm,
                    onDismiss = { sheet = Sheet.None }
                )
            }
        }
        Sheet.Models -> ModelSheet(
            models = modelUi.models,
            selectedId = modelUi.selectedModelId,
            thinkingEffort = modelUi.thinkingEffort,
            onSelectModel = vm::selectModel,
            onSelectThinkingEffort = vm::selectThinkingEffort,
            onDismiss = { sheet = Sheet.None }
        )
        Sheet.Account -> AccountSheetHost(
            userName = userName,
            userEmail = userEmail,
            vm = vm,
            onSignOut = {
                sheet = Sheet.None
                authManager.signOut()
            },
            onDismiss = { sheet = Sheet.None }
        )
    }

    if (!isExpanded) {
        ArtifactModalBottomSheet(
            state = artifactUi.state,
            saving = artifactUi.saving,
            onSave = vm::saveArtifact,
            onOpenFile = vm::openFile,
            onDismiss = vm::closeArtifact
        )
    }
}

@Composable
private fun NewProjectSheetHost(
    vm: OrchViewModel,
    onDismiss: () -> Unit
) {
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    NewProjectSheet(
        projectBusy = workspace.projectBusy,
        projectError = workspace.projectError,
        onCreateProject = { name, path, repoUrl ->
            vm.createProject(name, path, repoUrl, onDismiss)
        },
        onClearError = vm::clearProjectError,
        onDismiss = onDismiss
    )
}

@Composable
private fun FilesSheetHost(
    repoName: String,
    vm: OrchViewModel,
    onDismiss: () -> Unit
) {
    val files by vm.files.collectAsStateWithLifecycle()
    FilesSheet(
        repoName = repoName,
        files = files,
        onBrowse = vm::browseFiles,
        onNavigateUp = vm::browseUp,
        onOpen = vm::openFile,
        onDismiss = onDismiss
    )
}

@Composable
private fun TerminalSheetHost(
    repoName: String,
    workspace: String,
    vm: OrchViewModel,
    onDismiss: () -> Unit
) {
    val terminal by vm.terminalState.collectAsStateWithLifecycle()
    TerminalSheet(
        repoName = repoName,
        workspace = workspace,
        terminal = terminal,
        onConnect = vm::connectTerminal,
        onInput = vm::sendTerminalInput,
        onResize = vm::resizeTerminal,
        onClear = vm::clearTerminal,
        onDisconnect = vm::disconnectTerminal,
        onDismiss = onDismiss
    )
}

@Composable
private fun AccountSheetHost(
    userName: String?,
    userEmail: String?,
    vm: OrchViewModel,
    onSignOut: () -> Unit,
    onDismiss: () -> Unit
) {
    val budget by vm.budget.collectAsStateWithLifecycle()
    AccountSheet(
        name = userName,
        email = userEmail,
        budget = budget,
        onSignOut = onSignOut,
        onDismiss = onDismiss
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
                .background(OrchBackground)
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
