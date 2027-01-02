package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import androidx.compose.runtime.Immutable
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.ArtifactState
import com.orch.app.data.OrchClientBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.artifactDisplayName
import com.orch.app.data.clientNormalizeWorkspacePath
import com.orch.app.data.normalizeWorkspaceUri
import com.orch.app.data.runCoreCatching
import com.orch.app.data.toUiMessage
import com.orch.app.model.ClientException
import com.orch.app.model.DirEntryDto
import com.orch.app.model.FileSearchMatchDto
import com.orch.app.model.ThreadSummaryDto
import com.orch.app.model.WorkspaceRefDto
import com.orch.app.model.clientConstants
import com.orch.app.terminal.SandboxTerminal
import com.orch.app.terminal.TerminalUi
import io.sentry.Sentry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class SyncState {
    Loading, Ready, Refreshing, Failed;

    fun pending() = if (this == Ready || this == Refreshing) Refreshing else Loading
}

@Immutable
data class WorkspaceUi(
    val workspaces: List<WorkspaceRefDto> = emptyList(),
    val workspaceSync: SyncState = SyncState.Loading,
    val activeWorkspaceUri: String = clientConstants.cloudDefaultWorkspace,
    val activeWorkspaceLabel: String = clientConstants.defaultWorkspaceLabel,
    val workspaceBusy: Boolean = false,
    val deletingWorkspaceUri: String? = null,
    val workspaceError: String? = null,
    val sessions: List<ThreadSummaryDto> = emptyList(),
    val sessionSync: SyncState = SyncState.Loading,
)

@Immutable
data class ArtifactUi(
    val state: ArtifactState = ArtifactState.Hidden,
    val saving: Boolean = false
)

@Immutable
data class FilesUi(
    val workspace: String = "",
    val currentPath: String = "",
    val query: String = "",
    val treeEntries: List<DirEntryDto> = emptyList(),
    val treeTruncated: Boolean = false,
    val searchEntries: List<FileSearchMatchDto> = emptyList(),
    val loading: Boolean = true,
    val error: String? = null
)

class WorkspaceController(
    private val scope: CoroutineScope,
    private val core: OrchClientBridge,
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
    val files: StateFlow<FilesUi> field = MutableStateFlow(FilesUi())
    val artifactUi: StateFlow<ArtifactUi> field = MutableStateFlow(ArtifactUi())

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
    private var openArtifactThreadId: String? = null
    private var openArtifactPreferDiff: Boolean = false
    private val pendingChangedPaths = LinkedHashMap<String, MutableSet<String>>()

    suspend fun applyWorkspaces(remote: List<WorkspaceRefDto>) {
        val epoch = selectionEpoch
        val uid = core.currentUserId().orEmpty()
        val savedUri = preferences.activeWorkspaceUri(uid).first()
        if (selectionEpoch != epoch) {
            workspaceState.update { it.copy(workspaces = remote, workspaceSync = SyncState.Ready) }
            return
        }
        val preferredUri = if (isThreadStarted()) currentWorkspaceUri() else savedUri
        val matched = remote.findByUri(preferredUri)
        val activeUri = matched?.workspaceUri ?: clientConstants.cloudDefaultWorkspace
        val activeLabel = matched?.label ?: clientConstants.defaultWorkspaceLabel
        workspaceState.update {
            it.copy(
                workspaces = remote,
                workspaceSync = SyncState.Ready,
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
        workspaceState.update { it.copy(workspaceSync = it.workspaceSync.pending()) }
        workspacesJob = scope.launch {
            runCoreCatching { core.api.listWorkspaces() }
                .onSuccess { applyWorkspaces(it) }
                .onFailure { err ->
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "workspace")
                        scope.setTag("orch.action", "refresh_workspaces")
                    }
                    workspaceState.update { it.copy(workspaceSync = SyncState.Failed) }
                }
        }
    }

    fun clearWorkspaceError() {
        workspaceState.update { it.copy(workspaceError = null) }
    }

    fun syncActiveWorkspace(workspaceUri: String, workspaceLabel: String) {
        selectionEpoch += 1
        val uri = workspaceUri.ifBlank { clientConstants.cloudDefaultWorkspace }
        val label = workspaceLabel.ifBlank { clientConstants.defaultWorkspaceLabel }
        workspaceState.update { it.copy(activeWorkspaceUri = uri, activeWorkspaceLabel = label) }
        onChatWorkspaceChanged(uri)
        val uid = core.currentUserId().orEmpty()
        scope.launch { preferences.setActiveWorkspaceUri(uid, if (isScratchWorkspace(uri)) null else uri) }
    }

    fun onChatWorkspaceChanged(workspace: String) {
        val normTarget = normalizeWorkspaceUri(workspace)
        val activeTerminalWorkspace = terminal.state.value.workspace
        if (activeTerminalWorkspace.isNotEmpty() && normalizeWorkspaceUri(activeTerminalWorkspace) != normTarget) {
            terminal.disconnect()
        }
        if (files.value.workspace.isNotEmpty() && normalizeWorkspaceUri(files.value.workspace) != normTarget) {
            filesJob?.cancel()
            fileRefreshJob?.cancel()
            files.value = FilesUi()
        }
        val openState = artifactUi.value.state
        val openRemoteWorkspace = when (openState) {
            is ArtifactState.Ready -> openArtifactWorkspace.takeIf { !openState.sourceKey.startsWith("content://") }
            is ArtifactState.Loading -> openArtifactWorkspace.takeIf { !openState.path.startsWith("content://") }
            else -> null
        }
        if (!openRemoteWorkspace.isNullOrEmpty() && normalizeWorkspaceUri(openRemoteWorkspace) != normTarget) {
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
            runCoreCatching {
                core.api.registerWorkspace(
                    workspaceUri = null,
                    label = trimmedLabel,
                    repoUrl = repoUrl?.trim()?.takeIf { it.isNotEmpty() },
                    initGit = initGit,
                )
            }.onSuccess { created ->
                selectionEpoch += 1
                onChatWorkspaceChanged(created.workspaceUri)
                val normCreated = normalizeWorkspaceUri(created.workspaceUri)
                workspaceState.update { state ->
                    val withoutDup = state.workspaces.filterNot { normalizeWorkspaceUri(it.workspaceUri) == normCreated }
                    state.copy(
                        workspaces = listOf(created) + withoutDup,
                        activeWorkspaceUri = created.workspaceUri,
                        activeWorkspaceLabel = created.label,
                        workspaceBusy = false,
                        workspaceError = null,
                    )
                }
                val uid = core.currentUserId().orEmpty()
                scope.launch { preferences.setActiveWorkspaceUri(uid, created.workspaceUri) }
                scope.launch { runCoreCatching { core.api.warmWorkspace(created.workspaceUri) } }
                onStartNewChat(created.workspaceUri, created.label)
                onSuccess()
            }.onFailure { error ->
                Sentry.captureException(error) { scope ->
                    scope.setTag("orch.area", "workspace")
                    scope.setTag("orch.action", "create_workspace")
                }
                workspaceState.update {
                    it.copy(workspaceBusy = false, workspaceError = error.toUiMessage())
                }
            }
        }
    }

    fun selectWorkspace(workspaceUri: String?) {
        activateWorkspace(workspaceUri, forceNewChat = false)
    }

    fun openNewChatInWorkspace(workspaceUri: String?) = activateWorkspace(workspaceUri, forceNewChat = true)

    private fun activateWorkspace(workspaceUri: String?, forceNewChat: Boolean): Boolean {
        selectionEpoch += 1
        val target = workspaceUri?.takeIf { !isScratchWorkspace(it) }?.let { uri ->
            workspaceState.value.workspaces.findByUri(uri)
        }
        if (workspaceUri != null && !isScratchWorkspace(workspaceUri) && target == null) {
            emitNotice("This workspace is unavailable.")
            return false
        }
        val nextUri = target?.workspaceUri ?: clientConstants.cloudDefaultWorkspace
        val nextLabel = target?.label ?: clientConstants.defaultWorkspaceLabel
        workspaceState.update { it.copy(activeWorkspaceUri = nextUri, activeWorkspaceLabel = nextLabel) }
        onChatWorkspaceChanged(nextUri)
        val uid = core.currentUserId().orEmpty()
        scope.launch { preferences.setActiveWorkspaceUri(uid, if (target == null) null else nextUri) }
        scope.launch { runCoreCatching { core.api.warmWorkspace(nextUri) } }
        dispatchChatWorkspace(nextUri, nextLabel, forceNewChat)
        return true
    }

    private fun dispatchChatWorkspace(uri: String, label: String, forceNewChat: Boolean) {
        if (forceNewChat || isThreadStarted()) {
            onStartNewChat(uri, label)
        } else {
            onWorkspaceSelectedForChat(uri, label)
        }
    }

    fun deleteWorkspace(workspaceUri: String) {
        val targetUri = workspaceUri.trim()
        if (targetUri.isEmpty() || isScratchWorkspace(targetUri) || workspaceState.value.deletingWorkspaceUri != null) {
            return
        }
        workspaceState.update { it.copy(deletingWorkspaceUri = targetUri) }
        scope.launch {
            runCoreCatching { core.api.deleteWorkspace(targetUri) }
                .onSuccess {
                    workspaceState.update { it.copy(deletingWorkspaceUri = null) }
                    applyWorkspaceDeleted(targetUri)
                }
                .onFailure { error ->
                    Sentry.captureException(error) { scope ->
                        scope.setTag("orch.area", "workspace")
                        scope.setTag("orch.action", "delete_workspace")
                    }
                    workspaceState.update { it.copy(deletingWorkspaceUri = null) }
                    emitNotice(error.toUiMessage())
                }
        }
    }

    fun applyWorkspaceDeleted(workspaceUri: String) {
        val normTarget = normalizeWorkspaceUri(workspaceUri)
        val stateBefore = workspaceState.value
        val activeDeleted = normalizeWorkspaceUri(stateBefore.activeWorkspaceUri) == normTarget ||
            normalizeWorkspaceUri(currentWorkspaceUri()) == normTarget
        workspaceState.update { state ->
            state.copy(
                workspaces = state.workspaces.filterNot { normalizeWorkspaceUri(it.workspaceUri) == normTarget },
                sessions = state.sessions.filterNot { normalizeWorkspaceUri(it.workspaceUri) == normTarget },
                activeWorkspaceUri = if (activeDeleted) clientConstants.cloudDefaultWorkspace else state.activeWorkspaceUri,
                activeWorkspaceLabel = if (activeDeleted) clientConstants.defaultWorkspaceLabel else state.activeWorkspaceLabel,
                deletingWorkspaceUri = state.deletingWorkspaceUri?.takeUnless { normalizeWorkspaceUri(it) == normTarget },
            )
        }
        core.invalidateFileCache(normTarget)
        scope.launch { artifactLoader.invalidate(normTarget, ".") }
        if (normalizeWorkspaceUri(terminal.state.value.workspace) == normTarget) {
            terminal.disconnect()
        }
        if (normalizeWorkspaceUri(files.value.workspace) == normTarget) {
            filesJob?.cancel()
            fileRefreshJob?.cancel()
            files.value = FilesUi()
        }
        if (openArtifactWorkspace?.let(::normalizeWorkspaceUri) == normTarget) {
            closeArtifact()
        }
        if (activeDeleted) {
            selectionEpoch += 1
            onChatWorkspaceChanged(clientConstants.cloudDefaultWorkspace)
            val uid = core.currentUserId().orEmpty()
            scope.launch { preferences.setActiveWorkspaceUri(uid, null) }
            dispatchChatWorkspace(clientConstants.cloudDefaultWorkspace, clientConstants.defaultWorkspaceLabel, forceNewChat = false)
        }
    }

    fun browseFiles(workspace: String, dir: String, query: String) {
        val requested = FilesUi(workspace = workspace, currentPath = dir, query = query.trim())
        val current = files.value
        val sameRequest = current.workspace == workspace &&
            current.currentPath == dir && current.query == requested.query
        val pending = if (sameRequest) current.copy(loading = true, error = null) else requested
        filesJob?.cancel()
        files.value = pending
        filesJob = scope.launch {
            if (!sameRequest && requested.query.isNotEmpty()) delay(FILE_SEARCH_DEBOUNCE_MS)
            val result = runCoreCatching {
                if (requested.query.isNotEmpty()) {
                    val hits = withContext(Dispatchers.Default) {
                        core.files(workspace, requested.query, FILE_LIST_LIMIT).distinctBy { it.path }
                    }
                    requested.copy(searchEntries = hits, loading = false)
                } else {
                    val (entries, truncated) = core.fileTree(workspace, dir.ifBlank { null })
                    requested.copy(treeEntries = entries, treeTruncated = truncated, loading = false)
                }
            }.getOrElse { err ->
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "files")
                    scope.setTag("orch.action", "browse")
                }
                pending.copy(loading = false, error = err.toUiMessage())
            }
            ensureActive()
            files.value = result
        }
    }

    fun onFilesChanged(workspaceUri: String, paths: List<String>) {
        val changedUri = normalizeWorkspaceUri(workspaceUri)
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
                val openSourceKey = when (val state = artifactUi.value.state) {
                    is ArtifactState.Ready -> state.sourceKey
                    is ArtifactState.Failed -> state.path
                    else -> null
                }
                val artifactWorkspace = openArtifactWorkspace
                if (
                    openSourceKey != null &&
                    artifactWorkspace != null &&
                    normalizeWorkspaceUri(artifactWorkspace) == wsUri &&
                    !openSourceKey.startsWith("content://") &&
                    wsPaths.any { p -> p == "." || clientNormalizeWorkspacePath(null, p) == clientNormalizeWorkspacePath(null, openSourceKey) }
                ) {
                    openFile(
                        artifactWorkspace,
                        openSourceKey,
                        threadId = openArtifactThreadId,
                        preferDiff = openArtifactPreferDiff,
                    )
                }
            }

            val currentFilesWs = normalizeWorkspaceUri(files.value.workspace)
            if (currentFilesWs !in batch) {
                return@launch
            }
            fileRefreshJob?.cancel()
            fileRefreshJob = scope.launch {
                delay(FILE_REFRESH_DEBOUNCE_MS)
                val latest = files.value
                if (normalizeWorkspaceUri(latest.workspace) == currentFilesWs) {
                    browseFiles(latest.workspace, latest.currentPath, latest.query)
                }
            }
        }
    }

    fun openFile(
        workspaceUri: String,
        path: String,
        threadId: String? = null,
        preferDiff: Boolean = false,
    ) {
        val workspace = normalizeWorkspaceUri(workspaceUri)
        openArtifactWorkspace = workspaceUri
        openArtifactThreadId = threadId
        openArtifactPreferDiff = preferDiff
        val isLocalUri = path.startsWith("content://")
        val name = artifactDisplayName(path)
        val subtitle = if (isLocalUri) name else path
        artifactJob?.cancel()
        artifactUi.update { current ->
            val ready = current.state as? ArtifactState.Ready
            if (ready?.sourceKey == path && ready.workspace == workspace) current
            else current.copy(state = ArtifactState.Loading(name, subtitle))
        }
        artifactJob = scope.launch {
            val state = try {
                artifactLoader.load(workspace, path, threadId = threadId, preferDiff = preferDiff)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Throwable) {
                Sentry.captureException(failure) { scope ->
                    scope.setTag("orch.area", "artifact")
                    scope.setTag("orch.action", "open_file")
                    scope.setExtra("workspace", workspace)
                    scope.setExtra("path", path)
                }
                ArtifactState.Failed(name, subtitle, failure.toUiMessage())
            }
            artifactUi.update { it.copy(state = state) }
        }
    }

    fun closeArtifact() {
        artifactJob?.cancel()
        openArtifactWorkspace = null
        openArtifactThreadId = null
        openArtifactPreferDiff = false
        artifactUi.update { it.copy(state = ArtifactState.Hidden) }
    }

    fun saveArtifact(state: ArtifactState.Ready, destination: Uri) {
        if (artifactUi.value.saving || artifactUi.value.state !== state) return
        val path = state.sourceKey
        val name = state.name
        val workspace = state.workspace
        artifactUi.update { it.copy(saving = true) }
        saveJob = scope.launch {
            val message = try {
                withContext(Dispatchers.IO) {
                    val file = artifactLoader.download(workspace, path, name)
                    val output = resolver.openOutputStream(destination, "wt")
                        ?: throw ClientException.InvalidInput("Unable to write the file.")
                    output.use { sink -> file.inputStream().use { it.copyTo(sink) } }
                }
                "Saved $name"
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Throwable) {
                Sentry.captureException(failure) { scope ->
                    scope.setTag("orch.area", "artifact")
                    scope.setTag("orch.action", "save_artifact")
                    scope.setExtra("path", path)
                }
                failure.toUiMessage()
            } finally {
                artifactUi.update { it.copy(saving = false) }
            }
            emitNotice(message)
        }
    }

    suspend fun searchWorkspaceFiles(workspace: String, query: String): List<FileSearchMatchDto> =
        withContext(Dispatchers.Default) { core.searchFileNames(workspace, query, 20) }

    fun connectTerminal(workspace: String, cols: Int, rows: Int) = terminal.connect(workspace, cols, rows)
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
        const val FILE_SEARCH_DEBOUNCE_MS = 250L
        const val FILE_REFRESH_DEBOUNCE_MS = 400L
        const val FILE_LIST_LIMIT = 500
    }
}

fun isScratchWorkspace(workspacePath: String?): Boolean {
    val norm = normalizeWorkspaceUri(workspacePath)
    return norm.isEmpty() || norm == clientConstants.cloudDefaultWorkspace
}

fun List<WorkspaceRefDto>.findByUri(uri: String?): WorkspaceRefDto? {
    val key = normalizeWorkspaceUri(uri)
    if (key.isEmpty()) return null
    return firstOrNull { normalizeWorkspaceUri(it.workspaceUri) == key }
}
