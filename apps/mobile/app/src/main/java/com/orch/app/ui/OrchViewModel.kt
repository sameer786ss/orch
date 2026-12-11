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
import com.orch.app.protocol.BudgetDto
import com.orch.app.protocol.UserEvent
import com.orch.app.terminal.TerminalUi
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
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
import java.io.File
import java.net.UnknownHostException

data class BudgetUi(
    val budget: BudgetDto? = null,
    val loading: Boolean = true,
    val error: String? = null
)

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

    private val _budget = MutableStateFlow(BudgetUi())
    val budget: StateFlow<BudgetUi> = _budget.asStateFlow()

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
            onMergeWorkspaceSessions = { items -> sessionsController.mergeWorkspaceSessions(items) },
            onStartNewChat = { projectId -> chatController.newChat(projectId) },
            emitNotice = ::emitNotice,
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
            onWorkspaceChanged = { workspace -> workspaceController.onChatWorkspaceChanged(workspace) },
            onSessionProjectResolved = { projectId -> workspaceController.syncActiveProject(projectId) },
            emitNotice = ::emitNotice,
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

    fun emitNotice(message: String) {
        _notices.tryEmit(message)
    }

    private fun captureUnexpected(error: Throwable) {
        if (error !is CancellationException && error !is UnknownHostException && error !is ApiError) {
            Sentry.captureException(error)
        }
    }

    private fun report(error: Throwable) {
        captureUnexpected(error)
        emitNotice(error.toApiError().message)
    }

    private fun bootstrapAll() {
        connectorsController.loadConnectors()
        viewModelScope.launch {
            val savedModelIdDeferred = async { preferences.modelId.first().takeIf { it.isNotBlank() } }
            val savedEffortDeferred = async { preferences.thinkingEffort.first() }
            val boot = runCatchingSuspend { core.bootstrap() }
                .onFailure { err ->
                    captureUnexpected(err)
                    _budget.value = BudgetUi(loading = false, error = err.toApiError().message)
                }
                .getOrNull() ?: return@launch

            chatController.setLimits(boot.limits)
            _budget.value = BudgetUi(budget = boot.budget, loading = false)
            chatController.applyModels(boot.models, savedModelIdDeferred.await(), savedEffortDeferred.await())
            workspaceController.applyProjects(boot.projects)
            sessionsController.refreshSessions()
        }
    }

    private fun handleUserEvent(event: UserEvent) {
        if (event is UserEvent.Heartbeat) return
        viewModelScope.launch {
            when (event) {
                is UserEvent.SessionChanged -> {
                    sessionsController.onSessionChanged(event)
                    sessionsController.scheduleRefreshSessions()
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
                    connectorsController.loadConnectors()
                    chatController.handleResyncRequired()
                }
                is UserEvent.Heartbeat -> Unit
            }
        }
    }

    fun refreshBudget() {
        viewModelScope.launch {
            _budget.value = _budget.value.copy(loading = true, error = null)
            runCatchingSuspend { core.budget() }
                .onSuccess { _budget.value = BudgetUi(budget = it, loading = false) }
                .onFailure { err ->
                    _budget.value = _budget.value.copy(loading = false, error = err.toApiError().message)
                }
        }
    }

    fun onOAuthRedirect(uri: Uri) {
        if (!uri.scheme.equals("orch", ignoreCase = true)) return
        val host = uri.host?.lowercase().orEmpty()
        val route = uri.path?.trim('/') ?: ""
        if (host != "oauth" || route != "composio") return
        val status = uri.getQueryParameter("status")?.lowercase().orEmpty()
        if (status == "success" || status == "connected") {
            emitNotice("Connector connected")
            connectorsController.loadConnectors()
        } else {
            val detail = uri.getQueryParameter("message")?.takeIf { it.isNotBlank() }
                ?: uri.getQueryParameter("error")?.takeIf { it.isNotBlank() }
                ?: "The connector sign-in was not completed."
            emitNotice(detail)
            connectorsController.loadConnectors()
        }
    }

    override fun onCleared() {
        sessionsController.shutdown()
        chatController.shutdown()
        workspaceController.shutdown()
        artifactLoader.shutdown()
        core.shutdown()
    }

    companion object {
        fun factory(application: Application, authManager: AuthManager) = viewModelFactory {
            initializer { OrchViewModel(application, authManager) }
        }
    }
}
