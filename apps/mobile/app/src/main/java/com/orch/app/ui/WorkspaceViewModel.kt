package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import com.orch.app.data.ArtifactContent
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.ArtifactState
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.OrchSentry
import com.orch.app.data.artifactDisplayName
import com.orch.app.data.normalizeFilePath
import com.orch.app.protocol.CreateProjectRequestDto
import com.orch.app.protocol.DirEntryDto
import com.orch.app.protocol.FileDiffDocumentDto
import com.orch.app.protocol.FileSearchMatchDto
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.ProjectDto
import com.orch.app.protocol.SessionSummaryDto
import com.orch.app.protocol.ToolDiffSummaryDto
import com.orch.app.protocol.apiError
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import com.orch.app.terminal.SandboxTerminal
import com.orch.app.terminal.TerminalUi
import com.orch.app.ui.components.formatUnifiedPatch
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
import java.io.File

data class WorkspaceUi(
    val projects: List<ProjectDto> = emptyList(),
    val projectsFailed: Boolean = false,
    val activeProjectId: String? = null,
    val deletingProjectId: String? = null,
    val projectBusy: Boolean = false,
    val projectError: String? = null,
    val sessions: List<SessionSummaryDto> = emptyList(),
    val sessionsFailed: Boolean = false,
    val sessionsNextCursor: String? = null,
    val loadingMoreSessions: Boolean = false
)

data class ArtifactUi(
    val state: ArtifactState = ArtifactState.Hidden,
    val saving: Boolean = false
)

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

class WorkspaceViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val preferences: OrchPreferences,
    private val artifactLoader: ArtifactLoader,
    private val resolver: ContentResolver,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val currentSessionId: () -> String,
    private val currentWorkspaceUri: () -> String,
    private val isChatProjectLocked: () -> Boolean,
    private val onProjectChangedForChat: (ProjectDto?) -> Unit,
    private val onProjectDeleted: (deletedProjectId: String, deletedWorkspaceUri: String?, nextProject: ProjectDto?) -> Unit,
    private val onMergeWorkspaceSessions: (List<SessionSummaryDto>) -> Unit,
    private val onStartNewChat: (String?) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val reportError: (Throwable) -> Unit
) {
    private val _files = MutableStateFlow(FilesUi())
    val files: StateFlow<FilesUi> = _files.asStateFlow()

    private val _artifactUi = MutableStateFlow(ArtifactUi())
    val artifactUi: StateFlow<ArtifactUi> = _artifactUi.asStateFlow()

    private val terminal = SandboxTerminal(core)
    val terminalState: StateFlow<TerminalUi> = terminal.state

    private var filesJob: Job? = null
    private var fileRefreshJob: Job? = null
    private var artifactJob: Job? = null
    private var projectsJob: Job? = null
    private var generalSelected: Boolean = false

    suspend fun applyProjects(remote: List<ProjectDto>) {
        val currentId = workspaceState.value.activeProjectId
        val preferred = currentId ?: preferences.activeProjectId.first()
        val next = resolveActiveProject(remote, preferred)
        workspaceState.update { state ->
            state.copy(
                projects = remote,
                projectsFailed = false,
                activeProjectId = next?.id
            )
        }
        if (next != null && currentId == null) {
            activateProject(next)
        } else if (!isChatProjectLocked()) {
            onProjectChangedForChat(next)
        }
    }

    fun refreshProjects() {
        if (projectsJob?.isActive == true) return
        projectsJob = scope.launch {
            runCatchingSuspend { core.api.listProjects() }
                .onSuccess { applyProjects(it) }
                .onFailure { err ->
                    OrchSentry.captureError(err, area = "workspace", action = "refresh_projects")
                    workspaceState.update { it.copy(projectsFailed = it.projects.isEmpty()) }
                }
        }
    }

    suspend fun loadProjects(): List<ProjectDto>? {
        val remote = runCatchingSuspend { core.api.listProjects() }.getOrNull() ?: return null
        workspaceState.update { it.copy(projects = remote, projectsFailed = false) }
        return remote
    }

    fun findProjectForWorkspace(
        workspacePath: String?,
        list: List<ProjectDto> = workspaceState.value.projects
    ): ProjectDto? {
        val target = normalizeWorkspacePath(workspacePath)
        if (target.isEmpty()) return null
        return list.firstOrNull { normalizeWorkspacePath(it.workspaceUri) == target }
    }

    private fun resolveActiveProject(
        list: List<ProjectDto>,
        preferredId: String?
    ): ProjectDto? {
        if (generalSelected) return null
        return preferredId?.let { id -> list.firstOrNull { it.id == id } }
    }

    fun clearProjectError() {
        workspaceState.update { it.copy(projectError = null) }
    }

    fun syncActiveProject(projectId: String?) {
        val resolved = projectId?.let { id -> workspaceState.value.projects.firstOrNull { it.id == id } }
        generalSelected = resolved == null
        if (workspaceState.value.activeProjectId != resolved?.id) {
            workspaceState.update { it.copy(activeProjectId = resolved?.id) }
            scope.launch { preferences.setActiveProjectId(resolved?.id) }
        }
    }

    fun onChatWorkspaceChanged(workspace: String) {
        val activeTerminalWorkspace = terminal.state.value.workspace
        if (activeTerminalWorkspace.isNotEmpty() && activeTerminalWorkspace != workspace) {
            terminal.disconnect()
        }
        if (_files.value.workspace.isNotEmpty() && _files.value.workspace != workspace) {
            filesJob?.cancel()
            fileRefreshJob?.cancel()
            _files.value = FilesUi(workspace = workspace)
        }
    }

    fun createProject(name: String, path: String?, repoUrl: String?, onSuccess: () -> Unit) {
        val trimmedName = name.trim()
        if (trimmedName.isEmpty() || workspaceState.value.projectBusy) return
        workspaceState.update { it.copy(projectBusy = true, projectError = null) }
        scope.launch {
            runCatchingSuspend {
                core.api.createProject(
                    CreateProjectRequestDto(
                        name = trimmedName,
                        repoUrl = repoUrl?.trim()?.takeIf { it.isNotEmpty() },
                        workspaceUri = path?.trim()?.takeIf { it.isNotEmpty() }
                    )
                )
            }.onSuccess { created ->
                generalSelected = false
                onChatWorkspaceChanged(created.workspaceUri)
                workspaceState.update { state ->
                    val withoutDup = state.projects.filterNot { it.id == created.id }
                    state.copy(
                        projects = listOf(created) + withoutDup,
                        projectsFailed = false,
                        activeProjectId = created.id,
                        projectBusy = false,
                        projectError = null
                    )
                }
                scope.launch { preferences.setActiveProjectId(created.id) }
                scope.launch { runCatchingSuspend { core.api.warmProject(created.id) } }
                onStartNewChat(created.id)
                onSuccess()
            }.onFailure { error ->
                OrchSentry.captureError(error, area = "workspace", action = "create_project")
                workspaceState.update {
                    it.copy(projectBusy = false, projectError = error.toApiError().message)
                }
            }
        }
    }

    fun selectProject(projectId: String?) {
        if (projectId == null) {
            generalSelected = true
            workspaceState.update { it.copy(activeProjectId = null) }
            onChatWorkspaceChanged(OrchConstants.CLOUD_SCRATCH_WORKSPACE)
            if (isChatProjectLocked()) {
                onStartNewChat(null)
            } else {
                onProjectChangedForChat(null)
            }
            scope.launch { preferences.setActiveProjectId(null) }
            refreshWorkspaceSessions(OrchConstants.CLOUD_SCRATCH_WORKSPACE)
            return
        }
        val target = workspaceState.value.projects.firstOrNull { it.id == projectId } ?: return
        generalSelected = false
        workspaceState.update { it.copy(activeProjectId = target.id) }
        activateProject(target)
        scope.launch { preferences.setActiveProjectId(target.id) }
        refreshWorkspaceSessions(target.workspaceUri)
    }

    private fun refreshWorkspaceSessions(workspace: String) {
        scope.launch {
            val page = runCatchingSuspend {
                core.api.listSessions(workspaceUri = workspace, limit = SessionsViewModel.SESSIONS_PAGE_SIZE, cursor = null)
            }.getOrNull() ?: return@launch
            onMergeWorkspaceSessions(page.sessions)
        }
    }

    fun deleteProject(projectId: String) {
        if (workspaceState.value.deletingProjectId != null) return
        val deletedProject = workspaceState.value.projects.firstOrNull { it.id == projectId }
        workspaceState.update { it.copy(deletingProjectId = projectId, projectError = null) }
        scope.launch {
            runCatchingSuspend { core.api.deleteProject(projectId) }
                .onSuccess {
                    val remaining = workspaceState.value.projects.filterNot { it.id == projectId }
                    val nextActive = if (workspaceState.value.activeProjectId == projectId) {
                        null
                    } else {
                        workspaceState.value.projects.firstOrNull { it.id == workspaceState.value.activeProjectId }
                    }
                    if (workspaceState.value.activeProjectId == projectId) {
                        generalSelected = true
                    }
                    workspaceState.update { state ->
                        state.copy(
                            projects = remaining,
                            deletingProjectId = null,
                            activeProjectId = nextActive?.id
                        )
                    }
                    scope.launch { preferences.setActiveProjectId(nextActive?.id) }
                    onProjectDeleted(projectId, deletedProject?.workspaceUri, nextActive)
                }
                .onFailure { error ->
                    workspaceState.update { it.copy(deletingProjectId = null) }
                    reportError(error)
                }
        }
    }

    private fun activateProject(project: ProjectDto) {
        onChatWorkspaceChanged(project.workspaceUri)
        if (isChatProjectLocked()) {
            onStartNewChat(project.id)
        } else {
            onProjectChangedForChat(project)
        }
        scope.launch { runCatchingSuspend { core.api.warmProject(project.id) } }
    }

    fun browseFiles(
        path: String = _files.value.currentPath,
        query: String = _files.value.query
    ) {
        val workspace = currentWorkspaceUri()
        val workspaceChanged = _files.value.workspace.isNotEmpty() && _files.value.workspace != workspace
        val targetPath = if (workspaceChanged) "" else path
        val targetQuery = if (workspaceChanged) "" else query
        filesJob?.cancel()
        _files.update {
            it.copy(
                workspace = workspace,
                currentPath = targetPath,
                query = targetQuery,
                loading = true,
                error = null
            )
        }
        filesJob = scope.launch {
            if (targetQuery.isNotBlank()) {
                runCatchingSuspend { core.files(workspace, targetQuery.trim(), FILE_LIST_LIMIT) }
                    .onSuccess { hits ->
                        if (_files.value.workspace != workspace) return@onSuccess
                        _files.update { it.copy(searchEntries = hits, loading = false, error = null) }
                    }
                    .onFailure { err ->
                        OrchSentry.captureError(
                            err,
                            area = "files",
                            action = "search",
                            extras = mapOf("workspace" to workspace)
                        )
                        if (_files.value.workspace != workspace) return@onFailure
                        _files.update { it.copy(searchEntries = emptyList(), loading = false, error = err.toApiError().message) }
                    }
            } else {
                runCatchingSuspend { core.fileTree(workspace, targetPath) }
                    .onSuccess { (entries, truncated) ->
                        if (_files.value.workspace != workspace) return@onSuccess
                        _files.update {
                            it.copy(
                                treeEntries = entries,
                                treeTruncated = truncated,
                                searchEntries = emptyList(),
                                loading = false,
                                error = null
                            )
                        }
                    }
                    .onFailure { err ->
                        OrchSentry.captureError(
                            err,
                            area = "files",
                            action = "list_tree",
                            extras = mapOf("workspace" to workspace, "path" to targetPath)
                        )
                        if (_files.value.workspace != workspace) return@onFailure
                        _files.update {
                            it.copy(treeEntries = emptyList(), treeTruncated = false, loading = false, error = err.toApiError().message)
                        }
                    }
            }
        }
    }

    fun browseUp() {
        val current = _files.value.currentPath.trimEnd('/')
        val parent = current.substringBeforeLast('/', "")
        browseFiles(path = parent, query = "")
    }

    fun onFileWritten(path: String?) {
        if (path.isNullOrBlank()) return
        val workspace = currentWorkspaceUri()
        core.invalidateFileCache(workspace)
        artifactLoader.invalidate(workspace, path)

        val openSourceKey = when (val state = _artifactUi.value.state) {
            is ArtifactState.Ready -> state.sourceKey
            is ArtifactState.Failed -> state.path
            else -> null
        }
        if (
            openSourceKey != null &&
            !openSourceKey.startsWith("upload://") &&
            !openSourceKey.startsWith("content://") &&
            !openSourceKey.startsWith("diff://") &&
            (path == "." || normalizeFilePath(path) == normalizeFilePath(openSourceKey))
        ) {
            openFile(openSourceKey)
        }

        val current = _files.value
        if (current.workspace != workspace || (current.treeEntries.isEmpty() && current.searchEntries.isEmpty())) return
        fileRefreshJob?.cancel()
        fileRefreshJob = scope.launch {
            delay(FILE_REFRESH_DEBOUNCE_MS)
            val latest = _files.value
            if (latest.workspace == currentWorkspaceUri() && (latest.treeEntries.isNotEmpty() || latest.searchEntries.isNotEmpty())) {
                browseFiles(latest.currentPath, latest.query)
            }
        }
    }

    fun openFile(path: String) {
        val workspace = currentWorkspaceUri()
        val isLocalUri = path.startsWith("upload://") || path.startsWith("content://")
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

    fun openDiff(summary: ToolDiffSummaryDto) {
        val name = "${artifactDisplayName(summary.path)} (diff)"
        val sessionId = currentSessionId()
        artifactJob?.cancel()
        _artifactUi.update { it.copy(state = ArtifactState.Loading(name, summary.path)) }
        artifactJob = scope.launch {
            val state = try {
                artifactLoader.loadDiff(sessionId, summary)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Throwable) {
                OrchSentry.captureError(
                    failure,
                    area = "artifact",
                    action = "open_diff",
                    extras = mapOf("sessionId" to sessionId, "path" to summary.path)
                )
                ArtifactState.Failed(name, summary.path, failure.toApiError().message)
            }
            _artifactUi.update { it.copy(state = state) }
        }
    }

    fun closeArtifact() {
        artifactJob?.cancel()
        _artifactUi.update { it.copy(state = ArtifactState.Hidden) }
    }

    fun saveArtifact(destination: Uri) {
        val current = _artifactUi.value
        val state = current.state as? ArtifactState.Ready ?: return
        val path = state.sourceKey
        val name = state.name
        if (current.saving) return
        val workspace = currentWorkspaceUri()
        _artifactUi.update { it.copy(saving = true) }
        scope.launch {
            val message = try {
                withContext(Dispatchers.IO) {
                    val output = resolver.openOutputStream(destination, "wt")
                        ?: throw apiError(-1, "Unable to write the file.")
                    val content = state.content
                    if (content is ArtifactContent.Diff) {
                        val patchBytes = formatUnifiedPatch(content.document).toByteArray(Charsets.UTF_8)
                        output.use { sink -> sink.write(patchBytes) }
                    } else {
                        val file = artifactLoader.download(workspace, path, name)
                        output.use { sink -> file.inputStream().use { it.copyTo(sink) } }
                    }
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

    suspend fun searchWorkspaceFiles(query: String): List<FileSearchMatchDto> {
        val workspace = currentWorkspaceUri()
        return runCatchingSuspend { core.searchFileNames(workspace, query.trim(), 20) }
            .getOrDefault(emptyList())
    }

    suspend fun loadUploadFile(workspaceUri: String, uploadKey: String): File? =
        artifactLoader.loadUploadFile(workspaceUri, uploadKey)

    suspend fun loadDiffDocument(toolCallId: String): FileDiffDocumentDto =
        artifactLoader.loadDiffDocument(currentSessionId(), toolCallId)

    fun connectTerminal(workspace: String, cols: Int, rows: Int) = terminal.connect(workspace, cols, rows)
    fun sendTerminalInput(data: String) = terminal.sendInput(data)
    fun clearTerminal() = terminal.clearOutput()
    fun disconnectTerminal() = terminal.disconnect()

    fun shutdown() {
        filesJob?.cancel()
        fileRefreshJob?.cancel()
        artifactJob?.cancel()
        projectsJob?.cancel()
        terminal.shutdown()
        artifactLoader.clear()
    }

    private companion object {
        const val FILE_REFRESH_DEBOUNCE_MS = 400L
        const val FILE_LIST_LIMIT = 500
    }
}

fun isScratchWorkspace(workspacePath: String?): Boolean {
    val trimmed = workspacePath?.trim().orEmpty()
    return trimmed.isEmpty() || trimmed == OrchConstants.CLOUD_SCRATCH_WORKSPACE
}

fun normalizeWorkspacePath(workspacePath: String?): String {
    val trimmed = workspacePath?.trim().orEmpty()
    return if (trimmed.length > 1) trimmed.trimEnd('/') else trimmed
}
