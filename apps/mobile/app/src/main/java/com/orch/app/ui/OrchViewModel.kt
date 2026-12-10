package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.orch.app.data.ApiError
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.AuthManager
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.runCatchingSuspend
import com.orch.app.data.toApiError
import com.orch.app.terminal.TerminalUi
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
import io.sentry.SpanStatus
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import com.orch.app.protocol.BudgetDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.UserEvent
import java.io.File
import java.net.UnknownHostException

class OrchViewModel(
    application: Application,
    val authManager: AuthManager
) : AndroidViewModel(application) {
    private val core = CoreBridge(authManager)
    private val preferences = OrchPreferences(application)
    private val resolver = application.contentResolver
    private val artifactLoader = ArtifactLoader(core, application.cacheDir, resolver)
    private val uploadDir = File(application.cacheDir, "uploads")

    private val _workspace = MutableStateFlow(WorkspaceUi())
    val workspace: StateFlow<WorkspaceUi> = _workspace.asStateFlow()

    private val _budget = MutableStateFlow<BudgetDto?>(null)
    val budget: StateFlow<BudgetDto?> = _budget.asStateFlow()

    private val _notices = MutableSharedFlow<String>(extraBufferCapacity = 16)
    val notices: SharedFlow<String> = _notices.asSharedFlow()

    val connectorsController = ConnectorsViewModel(
        scope = viewModelScope,
        core = core,
        reportError = ::report
    )

    val sessionsController = SessionsViewModel(
        scope = viewModelScope,
        core = core,
        workspaceState = _workspace,
        reportError = ::report
    )

    val workspaceController: WorkspaceViewModel

    val chatController: ChatStreamViewModel

    init {
        workspaceController = WorkspaceViewModel(
            scope = viewModelScope,
            core = core,
            preferences = preferences,
            artifactLoader = artifactLoader,
            resolver = resolver,
            workspaceState = _workspace,
            currentWorkspaceUri = { chatController.chat.value.workspaceUri },
            isChatProjectLocked = { chatController.chat.value.projectLocked },
            onProjectChangedForChat = { project -> chatController.onActiveProjectChanged(project) },
            onProjectDeleted = { deletedId, deletedWorkspace, nextProject ->
                if (deletedWorkspace != null) {
                    sessionsController.removeWorkspaceSessions(deletedWorkspace)
                }
                chatController.onProjectDeleted(deletedId, nextProject)
            },
            onStartNewChat = { projectId -> chatController.newChat(projectId) },
            reportError = ::report
        )

        chatController = ChatStreamViewModel(
            scope = viewModelScope,
            core = core,
            preferences = preferences,
            artifactLoader = artifactLoader,
            resolver = resolver,
            uploadDir = uploadDir,
            workspaceState = _workspace,
            sessionsVm = sessionsController,
            findProjectForWorkspace = { path, list -> workspaceController.findProjectForWorkspace(path, list) },
            loadProjects = { workspaceController.loadProjects() },
            onRefreshBudget = ::refreshBudget,
            onFileWritten = { path -> workspaceController.onFileWritten(path) },
            onDisconnectTerminal = { workspaceController.disconnectTerminal() },
            emitNotice = ::notice,
            reportError = ::report
        )

        bootstrapAll()
        core.startUserEvents(::handleUserEvent)
    }

    val modelUi: StateFlow<ModelUi> get() = chatController.modelUi
    val chat: StateFlow<ChatUi> get() = chatController.chat
    val attachments: StateFlow<List<PendingAttachment>> get() = chatController.attachments
    val files: StateFlow<FilesUi> get() = workspaceController.files
    val connectors: StateFlow<ConnectorsUi> get() = connectorsController.connectors
    val artifactUi: StateFlow<ArtifactUi> get() = workspaceController.artifactUi
    val terminalState: StateFlow<TerminalUi> get() = workspaceController.terminalState
    val saveResults: SharedFlow<String> get() = workspaceController.saveResults

    private fun notice(message: String) {
        _notices.tryEmit(message)
    }

    private fun captureUnexpected(error: Throwable) {
        if (error !is CancellationException && error !is UnknownHostException && error !is ApiError) {
            Sentry.captureException(error)
        }
    }

    private fun report(error: Throwable) {
        captureUnexpected(error)
        notice(error.toApiError().message)
    }

    private fun bootstrapAll() {
        viewModelScope.launch {
            val tx = Sentry.startTransaction("app.bootstrap", "ui.load")
            val savedModelIdDeferred = async { preferences.modelId.first().takeIf { it.isNotBlank() } }
            val savedEffortDeferred = async { preferences.thinkingEffort.first() }
            val boot = runCatchingSuspend { core.bootstrap() }
                .onFailure { err ->
                    tx.throwable = err
                    tx.finish(SpanStatus.INTERNAL_ERROR)
                    Sentry.reportFullyDisplayed()
                    captureUnexpected(err)
                }
                .getOrNull() ?: return@launch

            chatController.setLimits(boot.limits)
            _budget.value = boot.budget
            chatController.applyModels(boot.models, savedModelIdDeferred.await(), savedEffortDeferred.await())
            workspaceController.applyProjects(boot.projects)
            sessionsController.refreshSessions()
            tx.setData("models_count", boot.models.size)
            tx.setData("projects_count", boot.projects.size)
            tx.finish(SpanStatus.OK)
            Sentry.reportFullyDisplayed()
        }
    }

    private fun handleUserEvent(event: UserEvent) {
        when (event) {
            is UserEvent.SessionChanged -> {
                sessionsController.onSessionChanged(event)
                sessionsController.refreshSessions()
                chatController.handleSessionChanged(event)
            }
            is UserEvent.SessionDeleted -> {
                sessionsController.onSessionDeleted(event)
                chatController.handleSessionDeleted(event)
            }
            is UserEvent.ProjectsChanged -> workspaceController.refreshProjects()
            is UserEvent.BudgetChanged -> refreshBudget()
            is UserEvent.ResyncRequired -> {
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "sse.user_events"
                        message = "User event stream requested full resync"
                        level = SentryLevel.WARNING
                    }
                )
                workspaceController.refreshProjects()
                sessionsController.refreshSessions()
                refreshBudget()
                chatController.handleResyncRequired()
            }
            is UserEvent.Heartbeat -> Unit
        }
    }

    fun selectModel(id: String) = chatController.selectModel(id)
    fun selectThinkingEffort(effort: String) = chatController.selectThinkingEffort(effort)
    fun loadConnectors() = connectorsController.loadConnectors()
    fun connectConnector(id: String, onOpenUrl: (String) -> Unit) = connectorsController.connectConnector(id, onOpenUrl)
    fun disconnectConnector(id: String, accountId: String) = connectorsController.disconnectConnector(id, accountId)
    fun refreshProjects() = workspaceController.refreshProjects()
    fun clearProjectError() = workspaceController.clearProjectError()
    fun createProject(name: String, path: String?, repoUrl: String?, onSuccess: () -> Unit) =
        workspaceController.createProject(name, path, repoUrl, onSuccess)
    fun selectProject(projectId: String?) = workspaceController.selectProject(projectId)
    fun deleteProject(projectId: String) = workspaceController.deleteProject(projectId)
    fun refreshSessions() = sessionsController.refreshSessions()
    fun loadMoreSessions() = sessionsController.loadMoreSessions()
    fun refreshBudget() {
        viewModelScope.launch { runCatchingSuspend { core.budget() }.onSuccess { _budget.value = it } }
    }
    fun newChat(projectId: String? = _workspace.value.activeProjectId) = chatController.newChat(projectId)
    fun openSession(id: String, force: Boolean = false) = chatController.openSession(id, force)
    fun loadEarlier() = chatController.loadEarlier()
    fun deleteSession(id: String) = chatController.deleteSession(id)
    fun addAttachments(uris: List<Uri>) = chatController.addAttachments(uris)
    fun removeAttachment(uri: Uri) = chatController.removeAttachment(uri)
    fun send(text: String): Boolean = chatController.send(text)
    fun stop() = chatController.stop()
    fun browseFiles(path: String = files.value.currentPath, query: String = files.value.query) =
        workspaceController.browseFiles(path, query)
    fun browseUp() = workspaceController.browseUp()
    fun openFile(path: String) = workspaceController.openFile(path)
    fun closeArtifact() = workspaceController.closeArtifact()
    fun saveArtifact(destination: Uri) = workspaceController.saveArtifact(destination)
    suspend fun searchWorkspaceFiles(query: String) = workspaceController.searchWorkspaceFiles(query)
    suspend fun loadBlobFile(blobId: String): File? = workspaceController.loadBlobFile(blobId)
    fun connectTerminal(workspace: String, cols: Int, rows: Int) =
        workspaceController.connectTerminal(workspace, cols, rows)
    fun sendTerminalInput(data: String) = workspaceController.sendTerminalInput(data)
    fun resizeTerminal(cols: Int, rows: Int) = workspaceController.resizeTerminal(cols, rows)
    fun clearTerminal() = workspaceController.clearTerminal()
    fun disconnectTerminal() = workspaceController.disconnectTerminal()
    suspend fun startDictation(onEvent: (DictationEvent) -> Unit): Result<Unit> =
        chatController.startDictation(onEvent)
    fun pushDictationPcm(pcm16: ByteArray) = chatController.pushDictationPcm(pcm16)
    fun stopDictation() = chatController.stopDictation()
    fun cancelDictation() = chatController.cancelDictation()

    fun onOAuthRedirect(uri: Uri) {
        if (!uri.scheme.equals("orch", ignoreCase = true)) return
        val host = uri.host?.lowercase().orEmpty()
        val route = uri.path?.trim('/') ?: ""
        val isComposio = (host == "oauth" && route == "composio") || host == "oauth-callback"
        if (!isComposio) return
        val status = uri.getQueryParameter("status")?.lowercase().orEmpty()
        if (status == "success" || status == "connected") {
            notice("Connector connected")
            loadConnectors()
        } else {
            val detail = uri.getQueryParameter("message")?.takeIf { it.isNotBlank() }
                ?: uri.getQueryParameter("error")?.takeIf { it.isNotBlank() }
                ?: "The connector sign-in was not completed."
            notice(detail)
            loadConnectors()
        }
    }

    override fun onCleared() {
        core.stopUserEvents()
        chatController.shutdown()
        workspaceController.shutdown()
    }

    companion object {
        fun factory(application: Application, authManager: AuthManager) = viewModelFactory {
            initializer { OrchViewModel(application, authManager) }
        }
    }
}
