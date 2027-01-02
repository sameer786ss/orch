package com.orch.app.ui

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.orch.app.chat.TimelineRows
import com.orch.app.chat.TimelineSnapshot
import com.orch.app.chat.WorkRow
import com.orch.app.data.ArtifactState
import com.orch.app.data.normalizeWorkspaceUri
import com.orch.app.ui.chat.ChatScreen
import com.orch.app.ui.chat.ChatScreenActions
import com.orch.app.ui.chat.ComposerActions
import com.orch.app.ui.chat.ComposerRequest
import com.orch.app.ui.chat.WorkPanelContent
import com.orch.app.ui.components.ArtifactPanelContent
import com.orch.app.ui.components.OrchCenteredLoader
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchFullWindow
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.connectors.ConnectorsScreen
import com.orch.app.ui.home.LaunchAction
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.runs.RunsScreen
import com.orch.app.ui.runs.SearchScreen
import com.orch.app.ui.runs.displayTitle
import com.orch.app.ui.sheets.AccountSheet
import com.orch.app.ui.sheets.AttachmentSheet
import com.orch.app.ui.sheets.FilesPanelContent
import com.orch.app.ui.sheets.ModelSheet
import com.orch.app.ui.sheets.NewWorkspaceSheet
import com.orch.app.ui.sheets.TerminalPanelContent
import com.orch.app.ui.sheets.ToolRulesSheet
import com.orch.app.ui.sheets.WorkspacePickerSheet
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.ThemeMode
import com.orch.app.ui.workspaces.WorkspaceEntry
import com.orch.app.ui.workspaces.WorkspaceScreen
import com.orch.app.ui.workspaces.WorkspacesScreen
import com.orch.app.ui.workspaces.findEntry
import com.orch.app.ui.workspaces.sessionsInWorkspace
import com.orch.app.ui.workspaces.workspaceEntries
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

internal enum class Sheet { None, Attach, NewWorkspace, Models, Account, WorkspacePicker, ToolRules }

internal enum class Tool { Files, Terminal, Work }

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
        loading = workspace.sessionSync == SyncState.Loading || workspace.workspaceSync == SyncState.Loading,
        workspacesLoaded = workspace.workspaceSync == SyncState.Ready,
        sessions = workspace.sessions,
        loadFailed = workspace.workspaceSync == SyncState.Failed || workspace.sessionSync == SyncState.Failed,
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
        loadFailed = workspace.workspaceSync == SyncState.Failed,
        loading = workspace.workspaceSync == SyncState.Loading,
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
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit
) {
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    SearchScreen(
        snackbarHostState = snackbarHostState,
        loading = workspace.workspaceSync == SyncState.Loading || workspace.sessionSync == SyncState.Loading,
        loadFailed = workspace.workspaceSync == SyncState.Failed || workspace.sessionSync == SyncState.Failed,
        onRetry = vm::retryBootstrapIfNeeded,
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
        if (workspace.workspaceSync == SyncState.Ready) {
            val lifecycleOwner = LocalLifecycleOwner.current
            LaunchedEffect(uri, lifecycleOwner) {
                lifecycleOwner.lifecycle.currentStateFlow.first { it.isAtLeast(Lifecycle.State.RESUMED) }
                vm.emitNotice("This workspace is unavailable.")
                onBack()
            }
        } else if (workspace.workspaceSync == SyncState.Failed) {
            OrchEmptyState(
                title = "Couldn't load workspace",
                isError = true,
                actionLabel = stringResource(R.string.retry),
                onAction = vm::retryBootstrapIfNeeded
            )
        } else {
            OrchCenteredLoader()
        }
        return
    }
    val sessions = remember(workspace.sessions, entries, entry.key) {
        sessionsInWorkspace(workspace.sessions, entries, entry.key)
    }
    WorkspaceScreen(
        sessionSync = workspace.sessionSync,
        onRetry = vm::retryBootstrapIfNeeded,
        entry = entry,
        sessions = sessions,
        deleting = workspace.deletingWorkspaceUri?.let { normalizeWorkspaceUri(it) == entry.key } == true,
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
    requests: Flow<ComposerRequest>,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onAttach: () -> Unit,
    onPickModel: () -> Unit,
    onPickWorkspace: () -> Unit,
    onOpenWork: (WorkRow) -> Unit
) {
    val chat by remember(vm) {
        vm.chat.map(ChatUi::controls).distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = vm.chat.value.controls())
    val attachments by vm.attachments.collectAsStateWithLifecycle()
    val submittingInteractions by vm.chatController.submittingInteractions.collectAsStateWithLifecycle()
    val modelUi by vm.modelUi.collectAsStateWithLifecycle()
    val dictation by vm.dictationUi.collectAsStateWithLifecycle()
    val title by remember(vm) {
        combine(
            vm.workspace.map { it.sessions }.distinctUntilChanged(),
            vm.chat.map { it.threadId }.distinctUntilChanged()
        ) { sessions, threadId ->
            threadId?.let { id -> sessions.firstOrNull { it.id == id }?.displayTitle() } ?: "New conversation"
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = "New conversation")
    val workspaceRepo by remember(vm) {
        combine(
            vm.workspace.map { it.workspaces }.distinctUntilChanged(),
            vm.chat.map { normalizeWorkspaceUri(it.workspaceUri) }.distinctUntilChanged()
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
        onOpenWork
    ) {
        ChatScreenActions(
            onBack = onBack,
            onPickWorkspace = onPickWorkspace,
            onOpenWork = onOpenWork,
            onOpenFile = { path ->
                vm.workspaceController.openFile(
                    vm.chat.value.workspaceUri,
                    path,
                    threadId = vm.chat.value.threadId,
                    preferDiff = true,
                )
            },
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
        timeline = vm.chatController.rows,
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
        requests = requests,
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
        vm.chatController.rows.map { projection ->
            projection?.takeIf { it.conversation == vm.chat.value.conversationKey }?.changedPaths.orEmpty()
        }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = emptySet())
    return paths
}

@Composable
private fun rememberWorkRow(vm: OrchViewModel, key: String?): State<WorkRow?> {
    val source = vm.chatController.rows
    fun TimelineRows?.findWork(): WorkRow? =
        if (key == null || this?.conversation != vm.chat.value.conversationKey) null
        else rows.firstOrNull { it.key == key } as? WorkRow
    return remember(vm, key) {
        source.map { it.findWork() }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = source.value.findWork())
}

@Composable
private fun rememberToolsTarget(vm: OrchViewModel, uri: String?, dismiss: () -> Unit): ToolsTarget? {
    if (uri == null) {
        val chat by remember(vm) {
            vm.chat.map(ChatUi::controls).distinctUntilChanged()
        }.collectAsStateWithLifecycle(initialValue = vm.chat.value.controls())
        if (chat.loading) {
            OrchCenteredLoader()
            return null
        }
        if (chat.loadFailed || chat.workspaceUri.isBlank()) {
            LaunchedEffect(chat.conversationKey) { dismiss() }
            return null
        }
        return ToolsTarget(chat.workspaceUri, chat.workspaceName, true)
    }
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    val entry = remember(uri, workspace.workspaces) { workspaceEntries(workspace.workspaces).findEntry(uri) }
    if (entry != null) return ToolsTarget(entry.uri, entry.label, false)
    when (workspace.workspaceSync) {
        SyncState.Loading, SyncState.Refreshing -> OrchCenteredLoader()
        SyncState.Failed -> OrchEmptyState(
            title = "Couldn't load workspace",
            isError = true,
            actionLabel = stringResource(R.string.retry),
            onAction = vm::retryBootstrapIfNeeded
        )
        SyncState.Ready -> LaunchedEffect(uri) {
            dismiss()
            vm.emitNotice("This workspace is unavailable.")
        }
    }
    return null
}

@Composable
private fun rememberMentionHandler(
    vm: OrchViewModel,
    artifactState: ArtifactState,
    onInsertMention: ((String) -> Unit)?
): ((String) -> Unit)? {
    if (onInsertMention == null) return null
    val chatWorkspaceKey by remember(vm) {
        vm.chat.map { normalizeWorkspaceUri(it.workspaceUri) }.distinctUntilChanged()
    }.collectAsStateWithLifecycle(initialValue = normalizeWorkspaceUri(vm.chat.value.workspaceUri))
    val artifactWorkspaceKey = (artifactState as? ArtifactState.Ready)?.workspace?.let { normalizeWorkspaceUri(it) }
    return if (artifactWorkspaceKey == chatWorkspaceKey) onInsertMention else null
}

@Composable
internal fun InspectorHost(
    vm: OrchViewModel,
    tool: Tool?,
    workKey: String?,
    workspaceUri: String?,
    artifactVisible: Boolean,
    paneWidth: Dp?,
    onInsertMention: ((String) -> Unit)?,
    onDismiss: () -> Unit
) {
    if (tool == null && !artifactVisible) return
    val docked = paneWidth != null
    val dismiss = if (artifactVisible) vm.workspaceController::closeArtifact else onDismiss
    val content: @Composable (() -> Unit, (() -> Unit) -> Unit) -> Unit = { close, finish ->
        when {
            artifactVisible -> {
                val artifact by vm.artifactUi.collectAsStateWithLifecycle()
                ArtifactPanelContent(
                    state = artifact.state,
                    saving = artifact.saving,
                    docked = docked,
                    onSave = vm.workspaceController::saveArtifact,
                    onMention = rememberMentionHandler(vm, artifact.state, onInsertMention),
                    onDismiss = close
                )
            }
            tool == Tool.Work -> {
                val work by rememberWorkRow(vm, workKey)
                val row = work
                if (row == null) {
                    val projection by vm.chatController.rows.collectAsStateWithLifecycle()
                    val chat by vm.chat.collectAsStateWithLifecycle()
                    if (chat.loading || projection?.conversation != chat.conversationKey) {
                        OrchCenteredLoader()
                    } else {
                        LaunchedEffect(workKey) { close() }
                    }
                } else {
                    WorkPanelContent(
                        row = row,
                        connectorIcons = rememberConnectorIcons(vm),
                        docked = docked,
                        onOpenFile = { path ->
                            val chatState = vm.chat.value
                            finish {
                                vm.workspaceController.openFile(
                                    chatState.workspaceUri,
                                    path,
                                    threadId = chatState.threadId,
                                    preferDiff = true,
                                )
                            }
                        },
                        onDismiss = close
                    )
                }
            }
            else -> {
                val target = rememberToolsTarget(vm, workspaceUri, close)
                if (target != null && tool == Tool.Files) {
                    val files by vm.files.collectAsStateWithLifecycle()
                    FilesPanelContent(
                        workspaceLabel = target.label,
                        workspaceUri = target.uri,
                        files = files,
                        changedPaths = if (target.isChat) rememberChangedPaths(vm) else emptySet(),
                        docked = docked,
                        onBrowse = { path, query -> vm.workspaceController.browseFiles(target.uri, path, query) },
                        onOpen = { path ->
                            val threadId = if (target.isChat) vm.chat.value.threadId else null
                            finish {
                                vm.workspaceController.openFile(
                                    target.uri,
                                    path,
                                    threadId = threadId,
                                    preferDiff = false,
                                )
                            }
                        },
                        onDismiss = close
                    )
                } else if (target != null && tool == Tool.Terminal) {
                    val terminal by vm.terminalState.collectAsStateWithLifecycle()
                    TerminalPanelContent(
                        workspaceLabel = target.label,
                        workspaceUri = target.uri,
                        terminal = terminal,
                        onConnect = vm.workspaceController::connectTerminal,
                        onInput = vm.workspaceController::sendTerminalInput,
                        onClear = vm.workspaceController::clearTerminal,
                        onDisconnect = vm.workspaceController::disconnectTerminal,
                        onDismiss = close
                    )
                }
            }
        }
    }
    when {
        paneWidth != null -> Box(
            modifier = Modifier
                .width(paneWidth)
                .fillMaxHeight()
                .statusBarsPadding()
                .padding(end = OrchDimens.DockGutter, bottom = OrchDimens.DockGutter)
                .clip(MaterialTheme.shapes.extraLarge)
                .background(MaterialTheme.colorScheme.surfaceContainer)
        ) { content(dismiss) { it() } }
        artifactVisible || tool == Tool.Terminal -> OrchFullWindow(dismiss) { content(dismiss) { it() } }
        else -> OrchSheet(onDismiss = dismiss) { actions ->
            content(actions.close) { open ->
                actions.finish {
                    dismiss()
                    open()
                }
            }
        }
    }
}

@Composable
internal fun SheetsHost(
    vm: OrchViewModel,
    sheet: Sheet,
    newWorkspaceUrl: String?,
    user: UserIdentity,
    themeMode: ThemeMode,
    onThemeModeChange: (ThemeMode) -> Unit,
    onSheetChange: (Sheet) -> Unit,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onMentionFile: () -> Unit,
    onOpenFiles: () -> Unit,
    onOpenTerminal: () -> Unit,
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
            val toolsEnabled by remember(vm) {
                vm.chat.map { it.workspaceUri.isNotBlank() && !it.loading && !it.loadFailed }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(
                initialValue = vm.chat.value.let { it.workspaceUri.isNotBlank() && !it.loading && !it.loadFailed }
            )
            val modalities by remember(vm) {
                vm.modelUi.map { ui ->
                    ui.models.firstOrNull { it.id == ui.selectedModelId }?.modalities
                        ?: vm.chatController.selectedModalities()
                }.distinctUntilChanged()
            }.collectAsStateWithLifecycle(initialValue = vm.chatController.selectedModalities())
            AttachmentSheet(
                connectedConnectors = connected,
                toolsEnabled = toolsEnabled,
                modalities = modalities,
                onPickImages = onPickImages,
                onPickFiles = onPickFiles,
                onMentionFile = onMentionFile,
                onOpenFiles = onOpenFiles,
                onOpenTerminal = onOpenTerminal,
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
                subtitle = "The workspace this thread works in",
                onSelect = { uri ->
                    dismiss()
                    vm.workspaceController.selectWorkspace(uri)
                },
                onNewWorkspace = onNewWorkspace,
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
                onOpenToolRules = {
                    vm.loadToolRules(force = true)
                    onSheetChange(Sheet.ToolRules)
                },
                onThemeModeChange = onThemeModeChange,
                onSignOut = onSignOut,
                onDismiss = dismiss
            )
        }
        Sheet.ToolRules -> {
            val toolRules by vm.toolRules.collectAsStateWithLifecycle()
            val workspace by vm.workspace.collectAsStateWithLifecycle()
            ToolRulesSheet(
                toolRules = toolRules,
                workspaces = workspace.workspaces,
                onRetry = { vm.loadToolRules(force = true) },
                onDeletePolicy = vm::deleteToolPolicy,
                onDismiss = dismiss
            )
        }
    }
}
