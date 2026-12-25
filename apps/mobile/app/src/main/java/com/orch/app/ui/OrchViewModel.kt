package com.orch.app.ui

import android.app.Application
import android.net.Uri
import android.os.Build
import androidx.compose.runtime.Immutable
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.AuthManager
import com.orch.app.data.OrchClientBridge
import com.orch.app.data.isAuthFailure
import com.orch.app.data.runCoreCatching
import com.orch.app.data.toUiMessage
import com.orch.app.data.webAppHost
import com.orch.app.terminal.TerminalUi
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import uniffi.orch_protocol.BudgetStatusDto
import uniffi.orch_protocol.ToolPolicyDto
import uniffi.orch_protocol.UserEventDto
import uniffi.orch_protocol.UserEventPayload

@Immutable
data class BudgetUi(
    val budget: BudgetStatusDto? = null,
    val loading: Boolean = true,
    val error: String? = null
)

@Immutable
data class ToolRulesUi(
    val policies: List<ToolPolicyDto> = emptyList(),
    val loading: Boolean = false,
    val deletingIds: Set<String> = emptySet(),
    val error: String? = null,
)

class OrchViewModel(
    application: Application,
    val authManager: AuthManager
) : AndroidViewModel(application) {
    private val core = OrchClientBridge(authManager)
    private val preferences = authManager.preferences
    private val resolver = application.contentResolver
    private val artifactLoader = ArtifactLoader(core, application.cacheDir, resolver)

    private val workspaceState = MutableStateFlow(WorkspaceUi())
    val workspace: StateFlow<WorkspaceUi> = workspaceState.asStateFlow()

    val budget: StateFlow<BudgetUi> field = MutableStateFlow(BudgetUi())
    val toolRules: StateFlow<ToolRulesUi> field = MutableStateFlow(ToolRulesUi())
    val notices: SharedFlow<String> field = MutableSharedFlow(extraBufferCapacity = 16)

    val connectorsController = ConnectorsController(
        scope = viewModelScope,
        core = core,
        reportError = ::report
    )

    val sessionsController = SessionsController(
        scope = viewModelScope,
        core = core,
        workspaceState = workspaceState,
    )

    val chatController: ChatStreamController = ChatStreamController(
        scope = viewModelScope,
        core = core,
        preferences = preferences,
        resolver = resolver,
        workspaceState = workspaceState,
        sessionsController = sessionsController,
        onWorkspaceResolved = { uri, label -> workspaceController.syncActiveWorkspace(uri, label) },
        emitNotice = ::emitNotice,
        reportError = ::report
    )

    val workspaceController: WorkspaceController = WorkspaceController(
        scope = viewModelScope,
        core = core,
        preferences = preferences,
        artifactLoader = artifactLoader,
        resolver = resolver,
        workspaceState = workspaceState,
        currentWorkspaceUri = { chatController.chat.value.workspaceUri },
        isThreadStarted = { chatController.chat.value.threadId != null },
        onWorkspaceSelectedForChat = chatController::onWorkspaceSelected,
        onStartNewChat = chatController::newChat,
        emitNotice = ::emitNotice,
    )

    private var bootstrapJob: Job? = null
    private var budgetJob: Job? = null
    private var toolRulesJob: Job? = null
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
    val dictationUi: StateFlow<DictationUi> get() = chatController.dictationUi
    val dictationLevels: StateFlow<List<Float>> get() = chatController.dictationLevels
    val dictationCommands: Flow<DictationCommand> get() = chatController.dictationCommands
    val files: StateFlow<FilesUi> get() = workspaceController.files
    val connectors: StateFlow<ConnectorsUi> get() = connectorsController.connectors
    val artifactUi: StateFlow<ArtifactUi> get() = workspaceController.artifactUi
    val terminalState: StateFlow<TerminalUi> get() = workspaceController.terminalState

    fun emitNotice(message: String) {
        notices.tryEmit(message)
    }

    private fun report(error: Throwable) {
        Sentry.captureException(error) { scope ->
            scope.setTag("orch.area", "app")
            scope.setTag("orch.action", "operation")
        }
        emitNotice(error.toUiMessage())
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
        } else {
            chatController.cancelDictation()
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
        workspaceState.update { it.copy(workspaceSync = it.workspaceSync.pending(), sessionSync = it.sessionSync.pending()) }
        sessionsController.beginBootstrapSync()
        bootstrapJob = viewModelScope.launch {
            val uid = authManager.user.value?.id.orEmpty()
            val savedModelIdDeferred = async { preferences.modelId(uid).first().takeIf { it.isNotBlank() } }
            val savedEffortDeferred = async { preferences.thinkingEffort(uid).first() }
            val boot = runCoreCatching { core.api.bootstrap() }
                .onFailure { err ->
                    sessionsController.failBootstrapSync()
                    if (err.isAuthFailure()) {
                        authManager.signOut(err.toUiMessage())
                        return@onFailure
                    }
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "bootstrap")
                        scope.setTag("orch.action", "bootstrap_all")
                    }
                    workspaceState.value = workspaceState.value.copy(
                        workspaceSync = SyncState.Failed,
                        sessionSync = SyncState.Failed,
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
            runCoreCatching {
                core.api.registerPushToken(
                    fcmToken = token,
                    deviceLabel = Build.MODEL,
                )
            }.onSuccess {
                pushRegistered = true
            }.onFailure { err ->
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "notifications")
                    scope.setTag("orch.action", "register_push")
                }
            }
        }
    }

    private fun handleUserEvent(event: UserEventDto) {
        when (val payload = event.payload) {
            is UserEventPayload.BudgetUpdated -> {
                budgetEpoch += 1
                budgetJob?.cancel()
                budget.value = BudgetUi(budget = payload.budget, loading = false)
            }
            is UserEventPayload.WorkspaceFilesChanged -> {
                workspaceController.onFilesChanged(payload.workspaceUri, payload.paths)
            }
            is UserEventPayload.WorkspaceDeleted -> {
                workspaceController.applyWorkspaceDeleted(payload.workspaceUri)
            }
            UserEventPayload.ResyncRequired -> {
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "sse.user_events"
                        message = "User event stream requested full resync"
                        level = SentryLevel.WARNING
                    }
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
            budget.value = budget.value.copy(loading = true, error = null)
            runCoreCatching { core.api.getBudget() }
                .onSuccess {
                    if (budgetEpoch == epoch) {
                        budget.value = BudgetUi(budget = it, loading = false)
                    }
                }
                .onFailure { err ->
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "budget")
                        scope.setTag("orch.action", "refresh")
                    }
                    if (budgetEpoch == epoch) {
                        budget.value = budget.value.copy(loading = false, error = err.toUiMessage())
                    }
                }
        }
    }

    fun loadToolRules(force: Boolean = true) {
        if (!force && toolRulesJob?.isActive == true) return
        toolRulesJob?.cancel()
        toolRules.update { it.copy(loading = true, error = null) }
        toolRulesJob = viewModelScope.launch {
            runCoreCatching { core.api.listToolPolicies() }
                .onSuccess { policies ->
                    toolRules.update {
                        it.copy(policies = policies, loading = false, error = null)
                    }
                }
                .onFailure { err ->
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "policies")
                        scope.setTag("orch.action", "load")
                    }
                    toolRules.update {
                        it.copy(loading = false, error = err.toUiMessage())
                    }
                }
        }
    }

    fun deleteToolPolicy(policyId: String) {
        if (policyId in toolRules.value.deletingIds) return
        toolRules.update { it.copy(deletingIds = it.deletingIds + policyId) }
        viewModelScope.launch {
            runCoreCatching { core.api.deleteToolPolicy(policyId) }
                .onSuccess {
                    toolRules.update { state ->
                        state.copy(
                            policies = state.policies.filterNot { it.id == policyId },
                            deletingIds = state.deletingIds - policyId,
                        )
                    }
                }
                .onFailure { err ->
                    toolRules.update { it.copy(deletingIds = it.deletingIds - policyId) }
                    report(err)
                }
        }
    }

    fun onOAuthRedirect(uri: Uri) {
        if (!uri.scheme.equals("https", ignoreCase = true)) return
        if (!uri.host.equals(webAppHost, ignoreCase = true)) return
        if (uri.path?.trim('/') != "oauth/composio") return
        val status = uri.getQueryParameter("status")?.lowercase().orEmpty()
        val errorParam = (uri.getQueryParameter("error_description") ?: uri.getQueryParameter("error"))
            ?.takeIf { it.isNotBlank() }
        val connectedAccountId = uri.getQueryParameter("connectedAccountId")?.takeIf { it.isNotBlank() }
            ?: uri.getQueryParameter("connected_account_id")?.takeIf { it.isNotBlank() }
        val isSuccess = status in setOf("success", "connected", "active") ||
            (status.isBlank() && errorParam == null && connectedAccountId != null)
        Sentry.addBreadcrumb(
            Breadcrumb().apply {
                category = "integrations"
                message = "Handled Composio OAuth redirect"
                setData("status", status)
            }
        )
        if (isSuccess) {
            emitNotice("Integration connected")
            connectorsController.loadConnectors(force = true)
        } else if (status == "cancelled") {
            emitNotice("Integration sign-in was cancelled.")
        } else {
            val detail = uri.getQueryParameter("message")?.takeIf { it.isNotBlank() }
                ?: errorParam
                ?: "The integration sign-in was not completed."
            Sentry.captureMessage(detail) { scope ->
                scope.level = SentryLevel.WARNING
                scope.setTag("orch.area", "integrations")
                scope.setTag("orch.action", "oauth_redirect_error")
                scope.setExtra("status", status)
            }
            emitNotice(detail)
        }
    }

    override fun onCleared() {
        bootstrapJob?.cancel()
        budgetJob?.cancel()
        toolRulesJob?.cancel()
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
