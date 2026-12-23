package com.orch.app.ui

import android.app.Application
import android.net.Uri
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.AuthManager
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.model.BudgetStatus
import com.orch.app.protocol.model.PushPlatform
import com.orch.app.protocol.model.PushRegisterRequest
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import com.orch.app.terminal.TerminalUi
import io.sentry.SentryLevel
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

data class BudgetUi(
    val budget: BudgetStatus? = null,
    val loading: Boolean = true,
    val error: String? = null
)

class OrchViewModel(
    application: Application,
    val authManager: AuthManager
) : AndroidViewModel(application) {
    private val core = CoreBridge(authManager)
    private val preferences = authManager.preferences
    private val resolver = application.contentResolver
    private val artifactLoader = ArtifactLoader(core, application.cacheDir, resolver)

    private val _workspace = MutableStateFlow(WorkspaceUi())
    val workspace: StateFlow<WorkspaceUi> = _workspace.asStateFlow()

    private val _chat = MutableStateFlow(ChatUi())

    private val _budget = MutableStateFlow(BudgetUi())
    val budget: StateFlow<BudgetUi> = _budget.asStateFlow()

    private val _notices = MutableSharedFlow<String>(extraBufferCapacity = 16)
    val notices: SharedFlow<String> = _notices.asSharedFlow()

    val connectorsController = ConnectorsController(
        scope = viewModelScope,
        core = core,
        reportError = ::report
    )

    val sessionsController = SessionsController(
        scope = viewModelScope,
        core = core,
        workspaceState = _workspace,
    )

    private fun handleWorkspaceSelectedForChat(uri: String, label: String) {
        chatController.onWorkspaceSelected(uri, label)
    }

    private fun handleStartNewChat(uri: String, label: String) {
        chatController.newChat(uri, label)
    }

    val workspaceController = WorkspaceController(
        scope = viewModelScope,
        core = core,
        preferences = preferences,
        artifactLoader = artifactLoader,
        resolver = resolver,
        workspaceState = _workspace,
        currentWorkspaceUri = { _chat.value.workspaceUri },
        isThreadStarted = { _chat.value.threadId != null },
        onWorkspaceSelectedForChat = ::handleWorkspaceSelectedForChat,
        onStartNewChat = ::handleStartNewChat,
        emitNotice = ::emitNotice,
    )

    val chatController = ChatStreamController(
        scope = viewModelScope,
        core = core,
        preferences = preferences,
        resolver = resolver,
        workspaceState = _workspace,
        chatState = _chat,
        sessionsController = sessionsController,
        onWorkspaceResolved = { uri, label -> workspaceController.syncActiveWorkspace(uri, label) },
        emitNotice = ::emitNotice,
        reportError = ::report
    )

    private var bootstrapJob: Job? = null
    private var budgetJob: Job? = null
    private var budgetEpoch = 0L
    @Volatile
    private var bootstrapped = false
    @Volatile
    private var pushRegistered = false

    init {
        bootstrapAll()
        viewModelScope.launch {
            core.userEvents.collect(::handleUserEvent)
        }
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

    fun setForeground(foreground: Boolean) {
        core.setEventsActive(foreground)
        if (foreground) {
            if (!bootstrapped) {
                bootstrapAll()
            } else {
                if (!pushRegistered) registerFcmPushToken()
                if (!core.hasLastEventId()) refreshAll()
            }
        }
    }

    fun retryBootstrapIfNeeded() {
        if (!bootstrapped) bootstrapAll() else refreshAll()
    }

    fun retryBudgetOrBootstrap() {
        if (!bootstrapped) bootstrapAll() else refreshBudget()
    }

    private fun refreshAll() {
        workspaceController.refreshWorkspaces()
        sessionsController.refreshSessions()
        refreshBudget()
        connectorsController.loadConnectors(force = true)
        chatController.handleResyncRequired()
    }

    private fun bootstrapAll() {
        if (bootstrapJob?.isActive == true) return
        connectorsController.loadConnectors()
        refreshBudget()
        sessionsController.beginBootstrapSync()
        bootstrapJob = viewModelScope.launch {
            val uid = authManager.user.value?.id.orEmpty()
            val savedModelIdDeferred = async { preferences.modelId(uid).first().takeIf { it.isNotBlank() } }
            val savedEffortDeferred = async { preferences.thinkingEffort(uid).first() }
            val boot = runCatchingSuspend { core.api.bootstrap() }
                .onFailure { err ->
                    if (err is OrchApiException && (err.statusCode == 401 || err.statusCode == 403)) {
                        authManager.signOut(err.message)
                        return@onFailure
                    }
                    OrchSentry.captureError(err, area = "bootstrap", action = "bootstrap_all")
                    _workspace.value = _workspace.value.copy(
                        workspacesFailed = _workspace.value.workspaces.isEmpty(),
                        sessionsFailed = _workspace.value.sessions.isEmpty(),
                    )
                }
                .getOrNull() ?: return@launch

            bootstrapped = true
            chatController.setLimits(boot.limits)
            chatController.applyModels(boot.models, savedModelIdDeferred.await(), savedEffortDeferred.await())
            workspaceController.applyWorkspaces(boot.workspaces)
            sessionsController.applyInitialThreads(boot.threads)

            registerFcmPushToken()
        }
    }

    fun registerFcmPushToken() {
        viewModelScope.launch {
            val token = authManager.getFcmToken() ?: return@launch
            runCatchingSuspend {
                core.api.registerPush(
                    PushRegisterRequest(
                        platform = PushPlatform.ANDROID_FCM,
                        fcmToken = token,
                        deviceLabel = Build.MODEL,
                    )
                )
            }.onSuccess {
                pushRegistered = true
            }.onFailure { err ->
                OrchSentry.captureError(err, area = "notifications", action = "register_push")
            }
        }
    }

    private fun handleUserEvent(event: UserEvent) {
        when (event) {
            is UserEvent.BudgetUpdated -> {
                budgetEpoch += 1
                budgetJob?.cancel()
                _budget.value = BudgetUi(budget = event.budget, loading = false)
            }
            is UserEvent.WorkspaceFilesChanged -> {
                workspaceController.onFilesChanged(event.workspaceUri, event.paths)
            }
            is UserEvent.WorkspaceDeleted -> {
                workspaceController.applyWorkspaceDeleted(event.workspaceUri)
            }
            is UserEvent.ResyncRequired -> {
                OrchSentry.addBreadcrumb(
                    category = "sse.user_events",
                    message = "User event stream requested full resync",
                    level = SentryLevel.WARNING
                )
                core.clearLastEventId()
                refreshAll()
            }
            else -> chatController.applyUserEvent(event)
        }
    }

    fun refreshBudget() {
        budgetJob?.cancel()
        val epoch = ++budgetEpoch
        budgetJob = viewModelScope.launch {
            _budget.value = _budget.value.copy(loading = true, error = null)
            runCatchingSuspend { core.api.budget() }
                .onSuccess {
                    if (budgetEpoch == epoch) {
                        _budget.value = BudgetUi(budget = it, loading = false)
                    }
                }
                .onFailure { err ->
                    OrchSentry.captureError(err, area = "budget", action = "refresh")
                    if (budgetEpoch == epoch) {
                        _budget.value = _budget.value.copy(loading = false, error = err.toApiError().message)
                    }
                }
        }
    }

    fun onOAuthRedirect(uri: Uri) {
        if (!uri.scheme.equals("https", ignoreCase = true)) return
        if (!uri.host.equals(OrchNetwork.webAppHost, ignoreCase = true)) return
        if (uri.path?.trim('/') != "oauth/composio") return
        val status = uri.getQueryParameter("status")?.lowercase().orEmpty()
        val errorParam = (uri.getQueryParameter("error_description") ?: uri.getQueryParameter("error"))
            ?.takeIf { it.isNotBlank() }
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
        } else if (status == "cancelled") {
            emitNotice("Connector sign-in was cancelled.")
        } else {
            val detail = uri.getQueryParameter("message")?.takeIf { it.isNotBlank() }
                ?: errorParam
                ?: "The connector sign-in was not completed."
            OrchSentry.captureMessage(
                message = detail,
                area = "connectors",
                action = "oauth_redirect_error",
                extras = mapOf("status" to status)
            )
            emitNotice(detail)
        }
    }

    override fun onCleared() {
        bootstrapJob?.cancel()
        budgetJob?.cancel()
        connectorsController.shutdown()
        sessionsController.shutdown()
        chatController.shutdown()
        workspaceController.shutdown()
        artifactLoader.shutdown()
        core.shutdown()
        super.onCleared()
    }

    companion object {
        fun factory(application: Application, authManager: AuthManager) = viewModelFactory {
            initializer { OrchViewModel(application, authManager) }
        }
    }
}
