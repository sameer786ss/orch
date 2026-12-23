package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.ArtifactState
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.OrchSentry
import com.orch.app.data.artifactDisplayName
import com.orch.app.data.normalizeFilePath
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.apiError
import com.orch.app.protocol.model.DirEntry
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.RegisterWorkspaceRequest
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import com.orch.app.terminal.SandboxTerminal
import com.orch.app.terminal.TerminalUi
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

data class WorkspaceUi(
    val workspaces: List<WorkspaceRef> = emptyList(),
    val workspacesLoaded: Boolean = false,
    val workspacesFailed: Boolean = false,
    val activeWorkspaceUri: String = OrchConstants.CLOUD_DEFAULT_WORKSPACE,
    val activeWorkspaceLabel: String = OrchConstants.DEFAULT_WORKSPACE_LABEL,
    val workspaceBusy: Boolean = false,
    val deletingWorkspaceUri: String? = null,
    val workspaceError: String? = null,
    val sessions: List<ThreadSummary> = emptyList(),
    val sessionsFailed: Boolean = false,
)

data class ArtifactUi(
    val state: ArtifactState = ArtifactState.Hidden,
    val saving: Boolean = false
)

data class FilesUi(
    val workspace: String = "",
    val currentPath: String = "",
    val query: String = "",
    val treeEntries: List<DirEntry> = emptyList(),
    val treeTruncated: Boolean = false,
    val searchEntries: List<FileSearchMatch> = emptyList(),
    val loading: Boolean = true,
    val error: String? = null
)

class WorkspaceController(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val preferences: OrchPreferences,
    private val artifactLoader: ArtifactLoader,
    private val resolver: ContentResolver,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val currentWorkspaceUri: () -> String,
    private val isThreadStarted: () -> Boolean,
    private val onWorkspaceSelectedForChat: (workspaceUri: String, workspaceLabel: String) -> Unit,
    private val onStartNewChat: (workspaceUri: String, workspaceLabel: String) -> Unit,
    private val emitNotice: (String) -> Unit,
) {
    private val _files = MutableStateFlow(FilesUi())
    val files: StateFlow<FilesUi> = _files.asStateFlow()

    private val _artifactUi = MutableStateFlow(ArtifactUi())
    val artifactUi: StateFlow<ArtifactUi> = _artifactUi.asStateFlow()

    private val terminal = SandboxTerminal(core)
    val terminalState: StateFlow<TerminalUi> = terminal.state

    private var filesJob: Job? = null
    private var fileRefreshJob: Job? = null
    private var filesChangedJob: Job? = null
    private var artifactJob: Job? = null
    private var saveJob: Job? = null
    private var workspacesJob: Job? = null
    private var createWorkspaceJob: Job? = null
    private var selectionEpoch = 0L
    private var openArtifactWorkspace: String? = null
    private val pendingChangedPaths = LinkedHashMap<String, MutableSet<String>>()

    suspend fun applyWorkspaces(remote: List<WorkspaceRef>) {
        val epoch = selectionEpoch
        val uid = core.currentUserId().orEmpty()
        val savedUri = preferences.activeWorkspaceUri(uid).first()
        if (selectionEpoch != epoch) {
            workspaceState.update { it.copy(workspaces = remote, workspacesLoaded = true, workspacesFailed = false) }
            return
        }
        val preferredUri = if (isThreadStarted()) currentWorkspaceUri() else savedUri
        val matched = preferredUri?.let { uri ->
            remote.firstOrNull { normalizeWorkspacePath(it.workspaceUri) == normalizeWorkspacePath(uri) }
        }
        val activeUri = matched?.workspaceUri ?: OrchConstants.CLOUD_DEFAULT_WORKSPACE
        val activeLabel = matched?.label ?: OrchConstants.DEFAULT_WORKSPACE_LABEL
        workspaceState.update {
            it.copy(
                workspaces = remote,
                workspacesLoaded = true,
                workspacesFailed = false,
                activeWorkspaceUri = activeUri,
                activeWorkspaceLabel = activeLabel,
            )
        }
        if (!isThreadStarted()) {
            onWorkspaceSelectedForChat(activeUri, activeLabel)
        }
    }

    fun refreshWorkspaces() {
        workspacesJob?.cancel()
        workspacesJob = scope.launch {
            runCatchingSuspend { core.api.listWorkspaces() }
                .onSuccess { applyWorkspaces(it) }
                .onFailure { err ->
                    OrchSentry.captureError(err, area = "workspace", action = "refresh_workspaces")
                    workspaceState.update { it.copy(workspacesFailed = it.workspaces.isEmpty()) }
                }
        }
    }

    fun clearWorkspaceError() {
        workspaceState.update { it.copy(workspaceError = null) }
    }

    fun syncActiveWorkspace(workspaceUri: String, workspaceLabel: String) {
        selectionEpoch += 1
        val uri = workspaceUri.ifBlank { OrchConstants.CLOUD_DEFAULT_WORKSPACE }
        val label = workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }
        workspaceState.update { it.copy(activeWorkspaceUri = uri, activeWorkspaceLabel = label) }
        onChatWorkspaceChanged(uri)
        val uid = core.currentUserId().orEmpty()
        scope.launch { preferences.setActiveWorkspaceUri(uid, if (isScratchWorkspace(uri)) null else uri) }
    }

    fun onChatWorkspaceChanged(workspace: String) {
        val normTarget = normalizeWorkspacePath(workspace)
        val activeTerminalWorkspace = terminal.state.value.workspace
        if (activeTerminalWorkspace.isNotEmpty() && normalizeWorkspacePath(activeTerminalWorkspace) != normTarget) {
            terminal.disconnect()
        }
        if (_files.value.workspace.isNotEmpty() && normalizeWorkspacePath(_files.value.workspace) != normTarget) {
            filesJob?.cancel()
            fileRefreshJob?.cancel()
            _files.value = FilesUi(workspace = workspace, loading = false)
        }
        val openState = _artifactUi.value.state
        val openRemoteWorkspace = when (openState) {
            is ArtifactState.Ready -> openArtifactWorkspace.takeIf { !openState.sourceKey.startsWith("content://") }
            is ArtifactState.Loading -> openArtifactWorkspace.takeIf { !openState.path.startsWith("content://") }
            else -> null
        }
        if (!openRemoteWorkspace.isNullOrEmpty() && normalizeWorkspacePath(openRemoteWorkspace) != normTarget) {
            closeArtifact()
        }
    }

    fun cancelCreateWorkspace() {
        createWorkspaceJob?.cancel()
        createWorkspaceJob = null
        workspaceState.update { it.copy(workspaceBusy = false) }
    }

    fun createWorkspace(label: String, repoUrl: String?, initGit: Boolean = false, onSuccess: () -> Unit) {
        val trimmedLabel = label.trim()
        if (trimmedLabel.isEmpty() || workspaceState.value.workspaceBusy) return
        workspaceState.update { it.copy(workspaceBusy = true, workspaceError = null) }
        createWorkspaceJob?.cancel()
        createWorkspaceJob = scope.launch {
            runCatchingSuspend {
                core.api.registerWorkspace(
                    RegisterWorkspaceRequest(
                        label = trimmedLabel,
                        repoUrl = repoUrl?.trim()?.takeIf { it.isNotEmpty() },
                        initGit = initGit,
                    )
                )
            }.onSuccess { created ->
                selectionEpoch += 1
                onChatWorkspaceChanged(created.workspaceUri)
                val normCreated = normalizeWorkspacePath(created.workspaceUri)
                workspaceState.update { state ->
                    val withoutDup = state.workspaces.filterNot { normalizeWorkspacePath(it.workspaceUri) == normCreated }
                    state.copy(
                        workspaces = listOf(created) + withoutDup,
                        workspacesFailed = false,
                        activeWorkspaceUri = created.workspaceUri,
                        activeWorkspaceLabel = created.label,
                        workspaceBusy = false,
                        workspaceError = null,
                    )
                }
                val uid = core.currentUserId().orEmpty()
                scope.launch { preferences.setActiveWorkspaceUri(uid, created.workspaceUri) }
                scope.launch { runCatchingSuspend { core.api.warmWorkspace(created.workspaceUri) } }
                onStartNewChat(created.workspaceUri, created.label)
                onSuccess()
            }.onFailure { error ->
                OrchSentry.captureError(error, area = "workspace", action = "create_workspace")
                workspaceState.update {
                    it.copy(workspaceBusy = false, workspaceError = error.toApiError().message)
                }
            }
        }
    }

    fun selectWorkspace(workspaceUri: String?) = activateWorkspace(workspaceUri, forceNewChat = false)

    fun openNewChatInWorkspace(workspaceUri: String?) = activateWorkspace(workspaceUri, forceNewChat = true)

    private fun activateWorkspace(workspaceUri: String?, forceNewChat: Boolean) {
        selectionEpoch += 1
        val target = workspaceUri?.takeIf { !isScratchWorkspace(it) }?.let { uri ->
            workspaceState.value.workspaces.firstOrNull { normalizeWorkspacePath(it.workspaceUri) == normalizeWorkspacePath(uri) }
        }
        val nextUri = target?.workspaceUri ?: OrchConstants.CLOUD_DEFAULT_WORKSPACE
        val nextLabel = target?.label ?: OrchConstants.DEFAULT_WORKSPACE_LABEL
        workspaceState.update { it.copy(activeWorkspaceUri = nextUri, activeWorkspaceLabel = nextLabel) }
        onChatWorkspaceChanged(nextUri)
        val uid = core.currentUserId().orEmpty()
        scope.launch { preferences.setActiveWorkspaceUri(uid, if (target == null) null else nextUri) }
        scope.launch { runCatchingSuspend { core.api.warmWorkspace(nextUri) } }
        if (forceNewChat || isThreadStarted()) {
            onStartNewChat(nextUri, nextLabel)
        } else {
            onWorkspaceSelectedForChat(nextUri, nextLabel)
        }
    }

    fun deleteWorkspace(workspaceUri: String) {
        val targetUri = workspaceUri.trim()
        if (targetUri.isEmpty() || isScratchWorkspace(targetUri) || workspaceState.value.deletingWorkspaceUri != null) {
            return
        }
        workspaceState.update { it.copy(deletingWorkspaceUri = targetUri) }
        scope.launch {
            runCatchingSuspend { core.api.deleteWorkspace(targetUri) }
                .onSuccess {
                    workspaceState.update { it.copy(deletingWorkspaceUri = null) }
                    applyWorkspaceDeleted(targetUri)
                }
                .onFailure { error ->
                    OrchSentry.captureError(error, area = "workspace", action = "delete_workspace")
                    workspaceState.update { it.copy(deletingWorkspaceUri = null) }
                    emitNotice(error.toApiError().message)
                }
        }
    }

    fun applyWorkspaceDeleted(workspaceUri: String) {
        val normTarget = normalizeWorkspacePath(workspaceUri)
        val stateBefore = workspaceState.value
        val activeDeleted = normalizeWorkspacePath(stateBefore.activeWorkspaceUri) == normTarget ||
            normalizeWorkspacePath(currentWorkspaceUri()) == normTarget
        workspaceState.update { state ->
            val nextWorkspaces = state.workspaces.filterNot {
                normalizeWorkspacePath(it.workspaceUri) == normTarget
            }
            val nextSessions = state.sessions.filterNot {
                normalizeWorkspacePath(it.workspaceUri) == normTarget
            }
            if (activeDeleted) {
                state.copy(
                    workspaces = nextWorkspaces,
                    sessions = nextSessions,
                    activeWorkspaceUri = OrchConstants.CLOUD_DEFAULT_WORKSPACE,
                    activeWorkspaceLabel = OrchConstants.DEFAULT_WORKSPACE_LABEL,
                    deletingWorkspaceUri = state.deletingWorkspaceUri?.takeUnless {
                        normalizeWorkspacePath(it) == normTarget
                    },
                )
            } else {
                state.copy(
                    workspaces = nextWorkspaces,
                    sessions = nextSessions,
                    deletingWorkspaceUri = state.deletingWorkspaceUri?.takeUnless {
                        normalizeWorkspacePath(it) == normTarget
                    },
                )
            }
        }
        core.invalidateFileCache(normTarget)
        scope.launch { artifactLoader.invalidate(normTarget, ".") }
        if (normalizeWorkspacePath(terminal.state.value.workspace) == normTarget) {
            terminal.disconnect()
        }
        if (normalizeWorkspacePath(_files.value.workspace) == normTarget) {
            filesJob?.cancel()
            fileRefreshJob?.cancel()
            _files.value = FilesUi()
        }
        if (openArtifactWorkspace?.let(::normalizeWorkspacePath) == normTarget) {
            closeArtifact()
        }
        if (activeDeleted) {
            selectionEpoch += 1
            onChatWorkspaceChanged(OrchConstants.CLOUD_DEFAULT_WORKSPACE)
            val uid = core.currentUserId().orEmpty()
            scope.launch { preferences.setActiveWorkspaceUri(uid, null) }
            if (isThreadStarted()) {
                onStartNewChat(OrchConstants.CLOUD_DEFAULT_WORKSPACE, OrchConstants.DEFAULT_WORKSPACE_LABEL)
            } else {
                onWorkspaceSelectedForChat(OrchConstants.CLOUD_DEFAULT_WORKSPACE, OrchConstants.DEFAULT_WORKSPACE_LABEL)
            }
        }
    }

    fun browseFiles(workspace: String, dir: String = "", query: String = "") {
        val cleanQuery = query.trim()
        filesJob?.cancel()
        _files.update {
            it.copy(
                workspace = workspace,
                currentPath = dir,
                query = query,
                loading = true,
                error = null,
            )
        }
        filesJob = scope.launch {
            runCatchingSuspend {
                if (cleanQuery.isNotEmpty()) {
                    val hits = core.files(workspace, cleanQuery, FILE_LIST_LIMIT)
                    FilesUi(
                        workspace = workspace,
                        currentPath = dir,
                        query = query,
                        treeEntries = emptyList(),
                        treeTruncated = false,
                        searchEntries = hits,
                        loading = false,
                    )
                } else {
                    val (entries, truncated) = core.fileTree(workspace, dir.ifBlank { null })
                    FilesUi(
                        workspace = workspace,
                        currentPath = dir,
                        query = query,
                        treeEntries = entries,
                        treeTruncated = truncated,
                        searchEntries = emptyList(),
                        loading = false,
                    )
                }
            }.onSuccess { next ->
                _files.value = next
            }.onFailure { err ->
                OrchSentry.captureError(err, area = "files", action = "browse")
                _files.update { it.copy(loading = false, error = err.toApiError().message) }
            }
        }
    }

    fun browseUp() {
        val current = _files.value.currentPath.trimEnd('/')
        if (current.isEmpty()) return
        browseFiles(_files.value.workspace, current.substringBeforeLast('/', ""), "")
    }

    fun onFilesChanged(workspaceUri: String, paths: List<String>) {
        val changedUri = normalizeWorkspacePath(workspaceUri)
        val targets = if (paths.isEmpty()) listOf(".") else paths
        core.invalidateFileCache(changedUri)
        val queued = pendingChangedPaths.getOrPut(changedUri) { LinkedHashSet() }
        if ("." in targets) {
            queued.clear()
            queued.add(".")
        } else if ("." !in queued) {
            queued.addAll(targets)
        }
        filesChangedJob?.cancel()
        filesChangedJob = scope.launch {
            val batch = pendingChangedPaths.toMap().mapValues { it.value.toList() }
            pendingChangedPaths.clear()
            for ((wsUri, wsPaths) in batch) {
                for (path in wsPaths) {
                    artifactLoader.invalidate(wsUri, path)
                }
                val openSourceKey = when (val state = _artifactUi.value.state) {
                    is ArtifactState.Ready -> state.sourceKey
                    is ArtifactState.Failed -> state.path
                    else -> null
                }
                val artifactWorkspace = openArtifactWorkspace
                if (
                    openSourceKey != null &&
                    artifactWorkspace != null &&
                    normalizeWorkspacePath(artifactWorkspace) == wsUri &&
                    !openSourceKey.startsWith("content://") &&
                    wsPaths.any { p -> p == "." || normalizeFilePath(p) == normalizeFilePath(openSourceKey) }
                ) {
                    openFile(artifactWorkspace, openSourceKey)
                }
            }

            val currentFilesWs = normalizeWorkspacePath(_files.value.workspace)
            if (currentFilesWs !in batch) {
                return@launch
            }
            fileRefreshJob?.cancel()
            fileRefreshJob = scope.launch {
                delay(FILE_REFRESH_DEBOUNCE_MS)
                val latest = _files.value
                if (normalizeWorkspacePath(latest.workspace) == currentFilesWs) {
                    browseFiles(latest.workspace, latest.currentPath, latest.query)
                }
            }
        }
    }

    fun openFile(workspaceUri: String, path: String) {
        val workspace = normalizeWorkspacePath(workspaceUri)
        openArtifactWorkspace = workspaceUri
        val isLocalUri = path.startsWith("content://")
        val name = artifactDisplayName(path)
        val subtitle = if (isLocalUri) name else path
        artifactJob?.cancel()
        _artifactUi.update { it.copy(state = ArtifactState.Loading(name, subtitle)) }
        artifactJob = scope.launch {
            val state = try {
                artifactLoader.load(workspace, path)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Throwable) {
                OrchSentry.captureError(
                    failure,
                    area = "artifact",
                    action = "open_file",
                    extras = mapOf("workspace" to workspace, "path" to path)
                )
                ArtifactState.Failed(name, subtitle, failure.toApiError().message)
            }
            _artifactUi.update { it.copy(state = state) }
        }
    }

    fun closeArtifact() {
        artifactJob?.cancel()
        openArtifactWorkspace = null
        _artifactUi.update { it.copy(state = ArtifactState.Hidden) }
    }

    fun saveArtifact(state: ArtifactState.Ready, destination: Uri) {
        if (_artifactUi.value.saving) return
        val path = state.sourceKey
        val name = state.name
        val workspace = state.workspace.ifBlank { openArtifactWorkspace ?: currentWorkspaceUri() }
        _artifactUi.update { it.copy(saving = true) }
        saveJob = scope.launch {
            val message = try {
                withContext(Dispatchers.IO) {
                    val file = artifactLoader.download(workspace, path, name)
                    val output = resolver.openOutputStream(destination, "wt")
                        ?: throw apiError(-1, "Unable to write the file.")
                    output.use { sink -> file.inputStream().use { it.copyTo(sink) } }
                }
                "Saved $name"
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Throwable) {
                OrchSentry.captureError(
                    failure,
                    area = "artifact",
                    action = "save_artifact",
                    extras = mapOf("path" to path)
                )
                failure.toApiError().message
            } finally {
                _artifactUi.update { it.copy(saving = false) }
            }
            emitNotice(message)
        }
    }

    suspend fun searchWorkspaceFiles(query: String): List<FileSearchMatch> {
        val workspace = currentWorkspaceUri()
        return runCatchingSuspend { core.searchFileNames(workspace, query.trim(), 20) }
            .onFailure { err ->
                OrchSentry.captureError(err, area = "files", action = "search_mentions")
            }
            .getOrDefault(emptyList())
    }

    fun connectTerminal(workspace: String, cols: Int, rows: Int) = terminal.connect(workspace, cols, rows)
    fun resizeTerminal(cols: Int, rows: Int) = terminal.resize(cols, rows)
    fun sendTerminalInput(data: String) = terminal.sendInput(data)
    fun clearTerminal() = terminal.clearOutput()
    fun disconnectTerminal() = terminal.disconnect()

    fun shutdown() {
        filesJob?.cancel()
        fileRefreshJob?.cancel()
        filesChangedJob?.cancel()
        artifactJob?.cancel()
        saveJob?.cancel()
        workspacesJob?.cancel()
        createWorkspaceJob?.cancel()
        terminal.shutdown()
    }

    private companion object {
        const val FILE_REFRESH_DEBOUNCE_MS = 400L
        const val FILE_LIST_LIMIT = 500
    }
}

fun isScratchWorkspace(workspacePath: String?): Boolean {
    val norm = normalizeWorkspacePath(workspacePath)
    return norm.isEmpty() || norm == OrchConstants.CLOUD_DEFAULT_WORKSPACE
}
