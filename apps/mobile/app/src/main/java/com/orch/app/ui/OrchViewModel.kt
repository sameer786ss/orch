package com.orch.app.ui

import android.app.Application
import android.net.Uri
import androidx.core.net.toUri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.orch.app.BuildConfig
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.AuthManager
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.BudgetStatusDto
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import com.orch.app.terminal.TerminalUi
import io.sentry.SentryLevel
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

data class BudgetUi(
    val budget: BudgetStatusDto? = null,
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

    private val _chat = MutableStateFlow(ChatUi(sessionId = ChatStreamViewModel.newSessionId()))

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

    private var onProjectChangedForChat: ((com.orch.app.protocol.ProjectDto?) -> Unit)? = null
    private var onProjectDeletedForChat: ((String, com.orch.app.protocol.ProjectDto?) -> Unit)? = null
    private var onStartNewChat: ((String?) -> Unit)? = null

    val workspaceController = WorkspaceViewModel(
        scope = viewModelScope,
        core = core,
        preferences = preferences,
        artifactLoader = artifactLoader,
        resolver = resolver,
        workspaceState = _workspace,
        currentSessionId = { _chat.value.sessionId },
        currentWorkspaceUri = { _chat.value.workspaceUri },
        isChatProjectLocked = { _chat.value.projectLocked },
        onProjectChangedForChat = { project -> onProjectChangedForChat?.invoke(project) },
        onProjectDeleted = { deletedId, deletedWorkspace, nextProject ->
            if (deletedWorkspace != null) {
                sessionsController.removeWorkspaceSessions(deletedWorkspace)
            }
            onProjectDeletedForChat?.invoke(deletedId, nextProject)
        },
        onMergeWorkspaceSessions = { items -> sessionsController.mergeWorkspaceSessions(items) },
        onStartNewChat = { projectId -> onStartNewChat?.invoke(projectId) },
        emitNotice = ::emitNotice,
        reportError = ::report
    )

    val chatController = ChatStreamViewModel(
        scope = viewModelScope,
        core = core,
        preferences = preferences,
        artifactLoader = artifactLoader,
        resolver = resolver,
        uploadDir = uploadDir,
        workspaceState = _workspace,
        chatState = _chat,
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

    init {
        onProjectChangedForChat = chatController::onActiveProjectChanged
        onProjectDeletedForChat = chatController::onProjectDeleted
        onStartNewChat = chatController::newChat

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

    private fun report(error: Throwable) {
        OrchSentry.captureError(error, area = "app", action = "operation")
        emitNotice(error.toApiError().message)
    }

    private fun bootstrapAll() {
        connectorsController.loadConnectors()
        viewModelScope.launch {
            val savedModelIdDeferred = async { preferences.modelId.first().takeIf { it.isNotBlank() } }
            val savedEffortDeferred = async { preferences.thinkingEffort.first() }
            val boot = runCatchingSuspend { core.api.bootstrap() }
                .onFailure { err ->
                    OrchSentry.captureError(err, area = "bootstrap", action = "bootstrap_all")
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
                is UserEvent.SessionUpdated -> {
                    sessionsController.onSessionUpdated(event)
                    sessionsController.scheduleRefreshSessions()
                    chatController.handleSessionUpdated(event)
                }
                is UserEvent.SessionDeleted -> {
                    sessionsController.onSessionDeleted(event)
                    chatController.handleSessionDeleted(event)
                }
                is UserEvent.BudgetUpdated -> {
                    _budget.value = BudgetUi(budget = event.budget, loading = false)
                }
                is UserEvent.WorkspaceFilesChanged -> {
                    if (event.paths.isEmpty()) {
                        workspaceController.onFileWritten(".")
                    } else {
                        event.paths.forEach { workspaceController.onFileWritten(it) }
                    }
                }
                is UserEvent.ResyncRequired -> {
                    OrchSentry.addBreadcrumb(
                        category = "sse.user_events",
                        message = "User event stream requested full resync",
                        level = SentryLevel.WARNING
                    )
                    workspaceController.refreshProjects()
                    sessionsController.refreshSessions()
                    refreshBudget()
                    connectorsController.loadConnectors(force = true)
                    chatController.handleResyncRequired()
                }
                is UserEvent.Heartbeat -> Unit
            }
        }
    }

    fun refreshBudget() {
        viewModelScope.launch {
            _budget.value = _budget.value.copy(loading = true, error = null)
            runCatchingSuspend { core.api.budget() }
                .onSuccess { _budget.value = BudgetUi(budget = it, loading = false) }
                .onFailure { err ->
                    OrchSentry.captureError(err, area = "budget", action = "refresh")
                    _budget.value = _budget.value.copy(loading = false, error = err.toApiError().message)
                }
        }
    }

    fun onOAuthRedirect(uri: Uri) {
        val expectedHost = BuildConfig.ORCH_WEB_BASE_URL.toUri().host
        if (!uri.scheme.equals("https", ignoreCase = true)) return
        if (expectedHost.isNullOrBlank() || !uri.host.equals(expectedHost, ignoreCase = true)) return
        if (uri.path?.trim('/') != "oauth/composio") return
        val status = uri.getQueryParameter("status")?.lowercase().orEmpty()
        val errorParam = uri.getQueryParameter("error")?.takeIf { it.isNotBlank() }
        val connectedAccountId = uri.getQueryParameter("connectedAccountId")?.takeIf { it.isNotBlank() }
            ?: uri.getQueryParameter("connected_account_id")?.takeIf { it.isNotBlank() }
        val isSuccess = status in setOf("success", "connected", "active") ||
            (status.isBlank() && errorParam == null && connectedAccountId != null)
        OrchSentry.addBreadcrumb(
            category = "connectors",
            message = "Handled Composio OAuth redirect",
            data = mapOf("status" to status)
        )
        if (isSuccess) {
            emitNotice("Connector connected")
            connectorsController.loadConnectors(force = true)
        } else {
            val detail = if (status == "cancelled") {
                "Connector sign-in was cancelled."
            } else {
                uri.getQueryParameter("message")?.takeIf { it.isNotBlank() }
                    ?: errorParam
                    ?: "The connector sign-in was not completed."
            }
            if (status != "cancelled") {
                OrchSentry.captureMessage(
                    message = detail,
                    area = "connectors",
                    action = "oauth_redirect_error",
                    extras = mapOf("status" to status)
                )
            }
            emitNotice(detail)
            connectorsController.loadConnectors(force = true)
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
