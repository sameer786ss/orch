package com.orch.app.ui

import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.orch.app.chat.WorkRow
import com.orch.app.data.ArtifactState
import com.orch.app.data.normalizeFilePath
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.ui.chat.ChatScreen
import com.orch.app.ui.chat.ChatScreenActions
import com.orch.app.ui.chat.ComposerActions
import com.orch.app.ui.chat.ComposerRequest
import com.orch.app.ui.chat.WorkPanelContent
import com.orch.app.ui.chat.WorkSheet
import com.orch.app.ui.chat.changedFiles
import com.orch.app.ui.components.ArtifactPanelContent
import com.orch.app.ui.components.ArtifactSheet
import com.orch.app.ui.components.OrchCenteredLoader
import com.orch.app.ui.connectors.ConnectorsScreen
import com.orch.app.ui.home.LaunchAction
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.runs.RunsScreen
import com.orch.app.ui.runs.SearchScreen
import com.orch.app.ui.runs.displayTitle
import com.orch.app.ui.sheets.AccountSheet
import com.orch.app.ui.sheets.AppearanceSheet
import com.orch.app.ui.sheets.AttachmentSheet
import com.orch.app.ui.sheets.FilesPanelContent
import com.orch.app.ui.sheets.FilesSheet
import com.orch.app.ui.sheets.ModelSheet
import com.orch.app.ui.sheets.NewWorkspaceSheet
import com.orch.app.ui.sheets.TerminalPanelContent
import com.orch.app.ui.sheets.TerminalSheet
import com.orch.app.ui.sheets.WorkspacePickerSheet
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.ThemeMode
import com.orch.app.ui.workspaces.WorkspaceEntry
import com.orch.app.ui.workspaces.WorkspaceScreen
import com.orch.app.ui.workspaces.WorkspacesScreen
import com.orch.app.ui.workspaces.findEntry
import com.orch.app.ui.workspaces.sessionsInWorkspace
import com.orch.app.ui.workspaces.workspaceEntries
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map

internal enum class Sheet { None, Attach, NewWorkspace, Work, Files, Terminal, Models, Account, Appearance, WorkspacePicker }

private enum class DockedPanel { Artifact, Files, Terminal, Work }

private data class ToolsTarget(val uri: String, val label: String, val isChat: Boolean)

@Composable
internal fun RunsHost(
    vm: OrchViewModel,
    user: UserIdentity,
    snackbarHostState: SnackbarHostState?,
    onOpenRun: (String) -> Unit,
    onNewWorkspace: () -> Unit,
    onSearch: () -> Unit,
    onAccount: () -> Unit,
    onLaunch: (LaunchAction) -> Unit
) {
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    RunsScreen(
        workspaces = workspace.workspaces,
        workspacesLoaded = workspace.workspacesLoaded,
        sessions = workspace.sessions,
        loadFailed = workspace.workspacesFailed || workspace.sessionsFailed,
        launchWorkspaceLabel = workspace.activeWorkspaceLabel,
        user = user,
        snackbarHostState = snackbarHostState,
        onRetry = vm::retryBootstrapIfNeeded,
        onOpenRun = onOpenRun,
        onDeleteRun = vm.chatController::deleteThread,
        onSelectWorkspace = vm.workspaceController::selectWorkspace,
        onNewWorkspace = onNewWorkspace,
        onSearch = onSearch,
        onAccount = onAccount,
        onLaunch = onLaunch
    )
}

@Composable
internal fun WorkspacesHost(
    vm: OrchViewModel,
    user: UserIdentity,
    snackbarHostState: SnackbarHostState?,
    onOpenWorkspace: (String) -> Unit,
    onNewWorkspace: (String?) -> Unit,
    onSearch: () -> Unit,
    onAccount: () -> Unit
) {
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    WorkspacesScreen(
        workspaces = workspace.workspaces,
        sessions = workspace.sessions,
        deletingWorkspaceUri = workspace.deletingWorkspaceUri,
        loadFailed = workspace.workspacesFailed,
        user = user,
        snackbarHostState = snackbarHostState,
        onRetry = vm::retryBootstrapIfNeeded,
        onOpenWorkspace = onOpenWorkspace,
        onDeleteWorkspace = vm.workspaceController::deleteWorkspace,
        onNewWorkspace = onNewWorkspace,
        onSearch = onSearch,
        onAccount = onAccount
    )
}

@Composable
internal fun ConnectorsHost(
    vm: OrchViewModel,
    user: UserIdentity,
    snackbarHostState: SnackbarHostState?,
    launchOAuth: (String) -> Unit,
    onAccount: () -> Unit
) {
    val connectors by vm.connectors.collectAsStateWithLifecycle()
    ConnectorsScreen(
        connectors = connectors,
        user = user,
        snackbarHostState = snackbarHostState,
        onRefresh = { vm.connectorsController.loadConnectors(force = true) },
        onConnect = { slug -> vm.connectorsController.connectConnector(slug, launchOAuth) },
        onDisconnect = vm.connectorsController::disconnectConnector,
        onAccount = onAccount
    )
}

@Composable
internal fun SearchHost(
    vm: OrchViewModel,
    onBack: () -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit
) {
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    SearchScreen(
        workspaces = workspace.workspaces,
        sessions = workspace.sessions,
        onBack = onBack,
        onOpenRun = onOpenRun,
        onOpenWorkspace = onOpenWorkspace
    )
}

@Composable
internal fun WorkspaceRouteHost(
    vm: OrchViewModel,
    uri: String,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenFiles: (WorkspaceEntry) -> Unit,
    onOpenTerminal: (WorkspaceEntry) -> Unit,
    onLaunch: (String, LaunchAction) -> Unit
) {
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    val entries = remember(workspace.workspaces) { workspaceEntries(workspace.workspaces) }
    val entry = remember(entries, uri) { entries.findEntry(uri) }
    if (entry == null) {
        if (workspace.workspacesLoaded) {
            LaunchedEffect(uri) { onBack() }
        } else {
            OrchCenteredLoader()
        }
        return
    }
    val sessions = remember(workspace.sessions, entries, entry.key) {
        sessionsInWorkspace(workspace.sessions, entries, entry.key)
    }
    WorkspaceScreen(
        entry = entry,
        sessions = sessions,
        deleting = workspace.deletingWorkspaceUri?.let { normalizeWorkspacePath(it) == entry.key } == true,
        snackbarHostState = snackbarHostState,
        onBack = onBack,
        onOpenRun = onOpenRun,
        onDeleteRun = vm.chatController::deleteThread,
        onOpenFiles = { onOpenFiles(entry) },
        onOpenTerminal = { onOpenTerminal(entry) },
        onLaunch = { action -> onLaunch(entry.uri, action) },
        onDelete = { vm.workspaceController.deleteWorkspace(entry.uri) }
    )
}

@Composable
internal fun ChatPaneHost(
    vm: OrchViewModel,
    user: UserIdentity,
    composerRequests: Flow<ComposerRequest>,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onPickWorkspace: () -> Unit,
    onOpenFiles: () -> Unit,
    onOpenTerminal: () -> Unit,
    onOpenWork: (WorkRow) -> Unit
) {
    val chat by vm.chat.collectAsStateWithLifecycle()
    val attachments by vm.attachments.collectAsStateWithLifecycle()
    val submittingInteractions by vm.chatController.submittingInteractions.collectAsStateWithLifecycle()
    val modelUi by vm.modelUi.collectAsStateWithLifecycle()
    val dictation by vm.dictationUi.collectAsStateWithLifecycle()
    val title by remember(vm) {
        combine(
            vm.workspace.map { it.sessions }.distinctUntilChanged(),
            vm.chat.map { it.threadId }.distinctUntilChanged()
        ) { sessions, threadId ->
            threadId?.let { id -> sessions.firstOrNull { it.id == id }?.displayTitle() } ?: "New run"
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = "New run")
    val workspaceRepo by remember(vm) {
        combine(
            vm.workspace.map { it.workspaces }.distinctUntilChanged(),
            vm.chat.map { normalizeWorkspacePath(it.workspaceUri) }.distinctUntilChanged()
        ) { workspaces, key ->
            workspaces.findByUri(key)?.repoUrl
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = null)

    val actions = remember(
        vm,
        onBack,
        onAttach,
        onPickModel,
        onPickWorkspace,
        onOpenFiles,
        onOpenTerminal,
        onOpenWork
    ) {
        ChatScreenActions(
            onBack = onBack,
            onPickWorkspace = onPickWorkspace,
            onOpenFiles = onOpenFiles,
            onOpenTerminal = onOpenTerminal,
            onOpenWork = onOpenWork,
            onOpenFile = { path -> vm.workspaceController.openFile(vm.chat.value.workspaceUri, path) },
            onRetryLoad = { vm.chat.value.threadId?.let { vm.chatController.openThread(it, force = true) } },
            composer = ComposerActions(
                onSend = vm.chatController::send,
                onStop = vm.chatController::stop,
                onAttach = onAttach,
                onPickModel = onPickModel,
                onSelectEffort = vm.chatController::selectThinkingEffort,
                onApproveTool = vm.chatController::respondApproval,
                onRespondQuestion = vm.chatController::respondQuestion,
                onRemoveAttachment = vm.chatController::removeAttachment,
                onBeginDictation = vm.chatController::beginDictation,
                onFinishDictation = vm.chatController::finishDictation,
                onCancelDictation = vm.chatController::cancelDictation,
                onSearchFiles = vm.workspaceController::searchWorkspaceFiles,
                onNotify = vm::emitNotice
            )
        )
    }

    ChatScreen(
        title = title,
        chat = chat,
        userName = user.name,
        workspaceRepo = workspaceRepo,
        attachments = attachments,
        models = modelUi.models,
        selectedModelId = modelUi.selectedModelId,
        thinkingEffort = modelUi.thinkingEffort,
        submittingInteractions = submittingInteractions,
        dictation = dictation,
        dictationLevels = vm.dictationLevels,
        dictationCommands = vm.dictationCommands,
        composerRequests = composerRequests,
        snackbarHostState = snackbarHostState,
        actions = actions
    )
}

@Composable
private fun rememberConnectorIcons(vm: OrchViewModel): Map<String, String> {
    val icons by remember(vm) {
        vm.connectors.map { state ->
            state.items.mapNotNull { item ->
                item.definition.logo?.trim()?.takeIf { it.isNotEmpty() }?.let { item.definition.slug.lowercase() to it }
            }.toMap()
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = emptyMap())
    return icons
}

@Composable
private fun rememberChangedPaths(vm: OrchViewModel): Set<String> {
    val paths by remember(vm) {
        vm.chat.map { state ->
            state.rows.filterIsInstance<WorkRow>().flatMapTo(HashSet()) { row ->
                changedFiles(row.items).map { normalizeFilePath(it.path) }
            }
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = emptySet())
    return paths
}

@Composable
private fun rememberWorkRow(vm: OrchViewModel, key: String?): State<WorkRow?> =
    remember(vm, key) {
        vm.chat.map { state -> key?.let { k -> state.rows.firstOrNull { it.key == k } as? WorkRow } }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = key?.let { k -> vm.chat.value.rows.firstOrNull { it.key == k } as? WorkRow })

@Composable
private fun rememberToolsTarget(vm: OrchViewModel, toolsWorkspaceUri: String?): ToolsTarget {
    val chatWorkspace by remember(vm) {
        vm.chat.map { it.workspaceUri to it.workspaceName }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.chat.value.workspaceUri to vm.chat.value.workspaceName)
    val workspaces by remember(vm) {
        vm.workspace.map { it.workspaces }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.workspace.value.workspaces)
    return remember(toolsWorkspaceUri, chatWorkspace, workspaces) {
        val entry = toolsWorkspaceUri?.let { workspaceEntries(workspaces).findEntry(it) }
        if (entry != null) {
            ToolsTarget(uri = entry.uri, label = entry.label, isChat = false)
        } else {
            ToolsTarget(uri = chatWorkspace.first, label = chatWorkspace.second, isChat = true)
        }
    }
}

@Composable
private fun rememberMentionHandler(
    vm: OrchViewModel,
    active: Boolean,
    artifactState: ArtifactState,
    onInsertMention: (String) -> Unit
): ((String) -> Unit)? {
    if (!active) return null
    val chatWorkspaceKey by remember(vm) {
        vm.chat.map { normalizeWorkspacePath(it.workspaceUri) }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = normalizeWorkspacePath(vm.chat.value.workspaceUri))
    val artifactWorkspaceKey = (artifactState as? ArtifactState.Ready)?.workspace?.let { normalizeWorkspacePath(it) }
    return if (artifactWorkspaceKey == chatWorkspaceKey) onInsertMention else null
}

@Composable
internal fun DockedInspectorHost(
    vm: OrchViewModel,
    sheet: Sheet,
    selectedWorkKey: String?,
    onInsertMention: (String) -> Unit,
    onDismissSheet: () -> Unit
) {
    val artifactUi by vm.artifactUi.collectAsStateWithLifecycle()
    val workRow by rememberWorkRow(vm, selectedWorkKey)
    val panel = when {
        artifactUi.state !is ArtifactState.Hidden -> DockedPanel.Artifact
        sheet == Sheet.Files -> DockedPanel.Files
        sheet == Sheet.Terminal -> DockedPanel.Terminal
        sheet == Sheet.Work && workRow != null -> DockedPanel.Work
        else -> null
    }
    var lastPanel by remember { mutableStateOf<DockedPanel?>(null) }
    if (panel != null) lastPanel = panel

    PredictiveBackHandler(enabled = panel != null) { progress ->
        try {
            progress.collect { }
            if (panel == DockedPanel.Artifact) vm.workspaceController.closeArtifact() else onDismissSheet()
        } catch (_: CancellationException) {
        }
    }

    val motion = MaterialTheme.motionScheme
    AnimatedVisibility(
        visible = panel != null,
        enter = fadeIn(motion.fastEffectsSpec()) + expandHorizontally(animationSpec = tween(220), expandFrom = Alignment.End),
        exit = fadeOut(motion.fastEffectsSpec()) + shrinkHorizontally(animationSpec = tween(180), shrinkTowards = Alignment.End),
        label = "dockedPanel"
    ) {
        val activePanel = panel ?: lastPanel ?: return@AnimatedVisibility
        val chatTarget = rememberToolsTarget(vm, toolsWorkspaceUri = null)

        Box(
            modifier = Modifier
                .width(OrchDimens.SupportingPaneWidth)
                .fillMaxHeight()
                .statusBarsPadding()
                .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
                .padding(end = 10.dp, bottom = 10.dp)
                .clip(MaterialTheme.shapes.extraLarge)
                .background(MaterialTheme.colorScheme.surfaceContainer)
        ) {
            when (activePanel) {
                DockedPanel.Artifact -> ArtifactPanelContent(
                    state = artifactUi.state,
                    saving = artifactUi.saving,
                    docked = true,
                    onSave = vm.workspaceController::saveArtifact,
                    onMention = rememberMentionHandler(vm, active = true, artifactState = artifactUi.state, onInsertMention = onInsertMention),
                    onDismiss = vm.workspaceController::closeArtifact
                )
                DockedPanel.Files -> {
                    val files by vm.files.collectAsStateWithLifecycle()
                    FilesPanelContent(
                        workspaceLabel = chatTarget.label,
                        workspaceUri = chatTarget.uri,
                        files = files,
                        changedPaths = rememberChangedPaths(vm),
                        docked = true,
                        onBrowse = { path, query -> vm.workspaceController.browseFiles(chatTarget.uri, path, query) },
                        onNavigateUp = vm.workspaceController::browseUp,
                        onOpen = { path -> vm.workspaceController.openFile(chatTarget.uri, path) },
                        onDismiss = onDismissSheet
                    )
                }
                DockedPanel.Terminal -> {
                    val terminal by vm.terminalState.collectAsStateWithLifecycle()
                    TerminalPanelContent(
                        workspaceLabel = chatTarget.label,
                        workspaceUri = chatTarget.uri,
                        terminal = terminal,
                        onConnect = vm.workspaceController::connectTerminal,
                        onResize = vm.workspaceController::resizeTerminal,
                        onInput = vm.workspaceController::sendTerminalInput,
                        onClear = vm.workspaceController::clearTerminal,
                        onDisconnect = vm.workspaceController::disconnectTerminal,
                        onDismiss = onDismissSheet
                    )
                }
                DockedPanel.Work -> {
                    val row = workRow ?: return@Box
                    WorkPanelContent(
                        row = row,
                        connectorIcons = rememberConnectorIcons(vm),
                        docked = true,
                        onOpenFile = { path -> vm.workspaceController.openFile(vm.chat.value.workspaceUri, path) },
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
    sheet: Sheet,
    docked: Boolean,
    selectedWorkKey: String?,
    toolsWorkspaceUri: String?,
    newWorkspaceUrl: String?,
    user: UserIdentity,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onSheetChange: (Sheet) -> Unit,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onMentionFile: () -> Unit,
    onOpenConnectors: () -> Unit,
    onNewWorkspace: () -> Unit,
    onWorkspaceCreated: (String) -> Unit,
    onSignOut: () -> Unit
) {
    val dismiss = { onSheetChange(Sheet.None) }
    when (sheet) {
        Sheet.None -> Unit
        Sheet.Attach -> {
            val connected by remember(vm) {
                vm.connectors.map { state -> state.items.filter { it.connected }.map { it.definition.name } }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(initialValue = emptyList())
            AttachmentSheet(
                connectedConnectors = connected,
                onPickImages = onPickImages,
                onPickFiles = onPickFiles,
                onMentionFile = onMentionFile,
                onOpenConnectors = onOpenConnectors,
                onDismiss = dismiss
            )
        }
        Sheet.NewWorkspace -> {
            val workspace by vm.workspace.collectAsStateWithLifecycle()
            NewWorkspaceSheet(
                initialRepoUrl = newWorkspaceUrl,
                workspaceBusy = workspace.workspaceBusy,
                workspaceError = workspace.workspaceError,
                onCreateWorkspace = { label, repoUrl, initGit ->
                    vm.workspaceController.createWorkspace(label, repoUrl, initGit) {
                        onSheetChange(Sheet.None)
                        onWorkspaceCreated(vm.workspace.value.activeWorkspaceUri)
                    }
                },
                onClearError = vm.workspaceController::clearWorkspaceError,
                onDismiss = {
                    vm.workspaceController.cancelCreateWorkspace()
                    dismiss()
                }
            )
        }
        Sheet.WorkspacePicker -> {
            val workspace by vm.workspace.collectAsStateWithLifecycle()
            val chatWorkspace by remember(vm) { vm.chat.map { it.workspaceUri }.distinctUntilChanged() }
                .collectAsStateWithLifecycle(initialValue = vm.chat.value.workspaceUri)
            WorkspacePickerSheet(
                workspaces = workspace.workspaces,
                sessions = workspace.sessions,
                selectedUri = chatWorkspace,
                includeAll = false,
                title = "Start in",
                subtitle = "The workspace this run works in",
                onSelect = { uri ->
                    dismiss()
                    vm.workspaceController.selectWorkspace(uri)
                },
                onNewWorkspace = onNewWorkspace,
                onDismiss = dismiss
            )
        }
        Sheet.Work -> if (!docked) {
            val workRow by rememberWorkRow(vm, selectedWorkKey)
            val row = workRow
            if (row != null) {
                WorkSheet(
                    row = row,
                    connectorIcons = rememberConnectorIcons(vm),
                    onOpenFile = { path -> vm.workspaceController.openFile(vm.chat.value.workspaceUri, path) },
                    onDismiss = dismiss
                )
            } else {
                LaunchedEffect(Unit) { dismiss() }
            }
        }
        Sheet.Files -> if (!docked) {
            val target = rememberToolsTarget(vm, toolsWorkspaceUri)
            val files by vm.files.collectAsStateWithLifecycle()
            FilesSheet(
                workspaceLabel = target.label,
                workspaceUri = target.uri,
                files = files,
                changedPaths = if (target.isChat) rememberChangedPaths(vm) else emptySet(),
                onBrowse = { path, query -> vm.workspaceController.browseFiles(target.uri, path, query) },
                onNavigateUp = vm.workspaceController::browseUp,
                onOpen = { path -> vm.workspaceController.openFile(target.uri, path) },
                onDismiss = dismiss
            )
        }
        Sheet.Terminal -> if (!docked) {
            val target = rememberToolsTarget(vm, toolsWorkspaceUri)
            val terminal by vm.terminalState.collectAsStateWithLifecycle()
            TerminalSheet(
                workspaceLabel = target.label,
                workspaceUri = target.uri,
                terminal = terminal,
                onConnect = vm.workspaceController::connectTerminal,
                onResize = vm.workspaceController::resizeTerminal,
                onInput = vm.workspaceController::sendTerminalInput,
                onClear = vm.workspaceController::clearTerminal,
                onDisconnect = vm.workspaceController::disconnectTerminal,
                onDismiss = dismiss
            )
        }
        Sheet.Models -> {
            val modelUi by vm.modelUi.collectAsStateWithLifecycle()
            ModelSheet(
                models = modelUi.models,
                selectedId = modelUi.selectedModelId,
                thinkingEffort = modelUi.thinkingEffort,
                onSelectModel = vm.chatController::selectModel,
                onSelectThinkingEffort = vm.chatController::selectThinkingEffort,
                onDismiss = dismiss
            )
        }
        Sheet.Account -> {
            val budgetUi by vm.budget.collectAsStateWithLifecycle()
            val connectedCount by remember(vm) {
                vm.connectors.map { state -> state.items.count { it.connected } }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(initialValue = 0)
            AccountSheet(
                name = user.name,
                email = user.email,
                photoUrl = user.photoUrl,
                budgetUi = budgetUi,
                themeMode = themeMode,
                connectedConnectors = connectedCount,
                onRetryBudget = vm::retryBudgetOrBootstrap,
                onOpenConnectors = onOpenConnectors,
                onOpenAppearance = { onSheetChange(Sheet.Appearance) },
                onSignOut = onSignOut,
                onDismiss = dismiss
            )
        }
        Sheet.Appearance -> AppearanceSheet(
            mode = themeMode,
            onSelect = onThemeModeChange,
            onDismiss = dismiss
        )
    }
}

@Composable
internal fun ArtifactHost(
    vm: OrchViewModel,
    chatOpen: Boolean,
    onInsertMention: (String) -> Unit
) {
    val artifactUi by vm.artifactUi.collectAsStateWithLifecycle()
    ArtifactSheet(
        state = artifactUi.state,
        saving = artifactUi.saving,
        onSave = vm.workspaceController::saveArtifact,
        onMention = rememberMentionHandler(vm, active = chatOpen, artifactState = artifactUi.state, onInsertMention = onInsertMention),
        onDismiss = vm.workspaceController::closeArtifact
    )
}
