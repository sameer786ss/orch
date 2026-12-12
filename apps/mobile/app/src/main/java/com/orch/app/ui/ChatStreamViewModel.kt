package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.orch.app.chat.ChatRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.QueuedRow
import com.orch.app.chat.rowsOf
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.protocol.AttachmentRefDto
import com.orch.app.protocol.AttachmentViewDto
import com.orch.app.protocol.ChatMessageViewDto
import com.orch.app.protocol.ChatSendRequestDto
import com.orch.app.protocol.ClientLimitsDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.MessageItemView
import com.orch.app.protocol.ModelOptionDto
import com.orch.app.protocol.ProjectDto
import com.orch.app.protocol.SessionHistoryResponseDto
import com.orch.app.protocol.SessionSummaryDto
import com.orch.app.protocol.TurnUsageDto
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.UiStreamEvent
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.apiError
import com.orch.app.protocol.runCatchingSuspend
import io.sentry.Sentry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.yield
import java.io.File
import java.util.UUID

const val DEFAULT_WORKSPACE_NAME = "General"

private val ModelOptionDto.defaultThinkingEffort: String
    get() = thinkingLevels.firstOrNull { it.equals("low", ignoreCase = true) }
        ?: thinkingLevels.firstOrNull()
        ?: "low"

data class ModelUi(
    val models: List<ModelOptionDto> = emptyList(),
    val selectedModelId: String = "",
    val thinkingEffort: String = "low"
)

data class SessionTokenUsage(
    val contextTokens: Long = 0L,
    val inputTokens: Long = 0L,
    val outputTokens: Long = 0L,
    val cachedTokens: Long = 0L,
    val reasoningTokens: Long = 0L
) {
    val cacheHitPercent: Int?
        get() = if (inputTokens > 0L) {
            ((cachedTokens * 100.0) / inputTokens.toDouble()).toInt().coerceIn(0, 100)
        } else {
            null
        }

    companion object {
        val ZERO = SessionTokenUsage()

        fun from(usage: TurnUsageDto): SessionTokenUsage = SessionTokenUsage(
            contextTokens = usage.contextTokens,
            inputTokens = usage.inputTokens,
            outputTokens = usage.outputTokens,
            cachedTokens = usage.cachedTokens,
            reasoningTokens = usage.reasoningTokens
        )

        fun from(summary: SessionSummaryDto): SessionTokenUsage = SessionTokenUsage(
            contextTokens = summary.totalInputTokens,
            inputTokens = summary.totalInputTokens,
            outputTokens = summary.totalOutputTokens,
            cachedTokens = 0L,
            reasoningTokens = 0L
        )
    }
}

data class ChatUi(
    val sessionId: String,
    val rows: List<ChatRow> = emptyList(),
    val streaming: Boolean = false,
    val loading: Boolean = false,
    val loadFailed: Boolean = false,
    val project: ProjectDto? = null,
    val projectLocked: Boolean = false,
    val usage: SessionTokenUsage = SessionTokenUsage.ZERO
) {
    val contextTokens: Long get() = usage.contextTokens
    val canSend: Boolean get() = !loadFailed
    val workspaceUri: String get() = project?.workspaceUri ?: OrchConstants.CLOUD_SCRATCH_WORKSPACE
    val workspaceName: String get() = project?.name ?: DEFAULT_WORKSPACE_NAME
}

data class PendingAttachment(
    val uri: Uri,
    val name: String,
    val size: Long,
    val isImage: Boolean
)

class ChatStreamViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val preferences: OrchPreferences,
    private val artifactLoader: ArtifactLoader,
    private val resolver: ContentResolver,
    private val uploadDir: File,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val sessionsVm: SessionsViewModel,
    private val findProjectForWorkspace: (String?, List<ProjectDto>) -> ProjectDto?,
    private val loadProjects: suspend () -> List<ProjectDto>?,
    private val onRefreshBudget: () -> Unit,
    private val onFileWritten: (String?) -> Unit,
    private val onWorkspaceChanged: (String) -> Unit,
    private val onSessionProjectResolved: (String?) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val reportError: (Throwable) -> Unit
) {
    private val _modelUi = MutableStateFlow(ModelUi())
    val modelUi: StateFlow<ModelUi> = _modelUi.asStateFlow()

    private val _chat = MutableStateFlow(ChatUi(sessionId = newSessionId()))
    val chat: StateFlow<ChatUi> = _chat.asStateFlow()

    private val _attachments = MutableStateFlow<List<PendingAttachment>>(emptyList())
    val attachments: StateFlow<List<PendingAttachment>> = _attachments.asStateFlow()

    private var limits: ClientLimitsDto? = null

    private val committedMessages = ArrayList<ChatMessageViewDto>()
    private var committedRows: List<ChatRow> = emptyList()
    private var optimisticUser: ChatMessageViewDto? = null
    private var optimisticPreviewUris: List<String?> = emptyList()

    private enum class TurnPhase {
        IDLE,
        UPLOADING,
        SENDING,
        STREAMING
    }

    private var activeMessage: ChatMessageViewDto? = null
    private var activeTurnUsage: TurnUsageDto? = null
    private var activeTurnCancelled = false
    private var queuedSteers: List<String> = emptyList()
    private var turnPhase: TurnPhase = TurnPhase.IDLE
    private var nextBefore: Long? = null
    private var hasMore: Boolean = false
    private var sessionUsage: SessionTokenUsage = SessionTokenUsage.ZERO

    private var loadingEarlier = false
    private var earlierFailed = false
    private var pagingGeneration = 0
    private var turnGeneration = 0

    private var streamJob: Job? = null
    private var historyJob: Job? = null
    private var publishJob: Job? = null

    private fun syncSentryScope() {
        val chatState = _chat.value
        val modelState = _modelUi.value
        Sentry.configureScope { s ->
            s.setTag("orch.session_id", chatState.sessionId)
            s.setTag("orch.workspace", chatState.workspaceUri)
            chatState.project?.id?.let { s.setTag("orch.project_id", it) } ?: s.removeTag("orch.project_id")
            if (modelState.selectedModelId.isNotBlank()) {
                s.setTag("orch.model", modelState.selectedModelId)
            }
            s.setTag("orch.thinking_effort", modelState.thinkingEffort)
            s.setContexts(
                "orch_session",
                mapOf(
                    "session_id" to chatState.sessionId,
                    "workspace" to chatState.workspaceUri,
                    "project_id" to (chatState.project?.id ?: ""),
                    "model" to modelState.selectedModelId,
                    "thinking_effort" to modelState.thinkingEffort,
                    "context_tokens" to chatState.usage.contextTokens,
                    "input_tokens" to chatState.usage.inputTokens,
                    "output_tokens" to chatState.usage.outputTokens,
                    "cached_tokens" to chatState.usage.cachedTokens,
                    "reasoning_tokens" to chatState.usage.reasoningTokens
                )
            )
        }
    }

    fun setLimits(next: ClientLimitsDto) {
        limits = next
    }

    fun applyModels(list: List<ModelOptionDto>, savedModelId: String?, savedEffort: String?) {
        if (list.isEmpty()) return
        val preferredId = _modelUi.value.selectedModelId.takeIf { it.isNotBlank() } ?: savedModelId
        val selected = list.firstOrNull { it.id == preferredId } ?: list.first()
        val effort = resolveThinkingEffort(selected, savedEffort ?: _modelUi.value.thinkingEffort)
        _modelUi.value = ModelUi(models = list, selectedModelId = selected.id, thinkingEffort = effort)
        syncSentryScope()
    }

    fun selectModel(id: String) {
        val current = _modelUi.value
        val model = current.models.firstOrNull { it.id == id } ?: return
        val nextEffort = resolveThinkingEffort(model, current.thinkingEffort)
        _modelUi.value = current.copy(selectedModelId = model.id, thinkingEffort = nextEffort)
        syncSentryScope()
        scope.launch {
            preferences.setModelId(model.id)
            preferences.setThinkingEffort(nextEffort)
        }
    }

    fun selectThinkingEffort(effort: String) {
        val current = _modelUi.value
        val model = current.models.firstOrNull { it.id == current.selectedModelId } ?: return
        val resolved = resolveThinkingEffort(model, effort)
        _modelUi.value = current.copy(thinkingEffort = resolved)
        syncSentryScope()
        scope.launch { preferences.setThinkingEffort(resolved) }
    }

    fun onActiveProjectChanged(project: ProjectDto?) {
        if (!_chat.value.projectLocked) {
            _chat.update { it.copy(project = project) }
            syncSentryScope()
        }
    }

    fun onProjectDeleted(deletedProjectId: String, nextProject: ProjectDto?) {
        val current = _chat.value
        if (current.project?.id == deletedProjectId) {
            if (current.projectLocked) {
                newChat(nextProject?.id)
            } else {
                _chat.update { it.copy(project = nextProject) }
                syncSentryScope()
            }
        }
    }

    fun newChat(projectId: String? = workspaceState.value.activeProjectId) {
        stopTracking()
        val nextId = newSessionId()
        resetSessionState()
        resetPaging()
        val resolvedProject = projectId?.let { id ->
            workspaceState.value.projects.firstOrNull { it.id == id }
        }
        onSessionProjectResolved(resolvedProject?.id)
        val nextChat = ChatUi(sessionId = nextId, project = resolvedProject)
        onWorkspaceChanged(nextChat.workspaceUri)
        _chat.value = nextChat
        _attachments.value = emptyList()
        syncSentryScope()
    }

    fun openSession(id: String, force: Boolean = false) {
        val sameSession = id == _chat.value.sessionId
        if (!force && sameSession && _chat.value.rows.isNotEmpty()) return
        stopTracking()
        resetSessionState()
        resetPaging()
        if (!sameSession) _attachments.value = emptyList()
        val summary = workspaceState.value.sessions.firstOrNull { it.id == id }
        val initialProject = findProjectForWorkspace(summary?.workspaceUri, workspaceState.value.projects)
            ?: _chat.value.project.takeIf { sameSession }
        onSessionProjectResolved(initialProject?.id)
        sessionUsage = summary?.let(SessionTokenUsage::from) ?: SessionTokenUsage.ZERO
        val nextChat = ChatUi(
            sessionId = id,
            loading = true,
            project = initialProject,
            usage = sessionUsage
        )
        onWorkspaceChanged(nextChat.workspaceUri)
        _chat.value = nextChat
        syncSentryScope()
        historyJob = scope.launch {
            val loadedDeferred = async {
                runCatchingSuspend { core.loadSession(sessionId = id, limit = HISTORY_LIMIT) }
            }
            val listDeferred = async { sessionsVm.loadSessions() }
            val projectsDeferred = async {
                val ws = workspaceState.value
                if (ws.projects.isEmpty() || ws.projectsFailed) loadProjects() else ws.projects
            }
            val hist = loadedDeferred.await().getOrElse {
                reportError(it)
                _chat.update { state -> state.copy(loading = false, loadFailed = true) }
                return@launch
            }
            val freshSummary = listDeferred.await()?.firstOrNull { it.id == id } ?: summary
            freshSummary?.let { sessionUsage = SessionTokenUsage.from(it) }
            val projectList = projectsDeferred.await() ?: workspaceState.value.projects
            val matchedProject = findProjectForWorkspace(freshSummary?.workspaceUri, projectList)
                ?: _chat.value.project
            onSessionProjectResolved(matchedProject?.id)
            onWorkspaceChanged(matchedProject?.workspaceUri ?: OrchConstants.CLOUD_SCRATCH_WORKSPACE)
            _chat.update { state -> state.copy(project = matchedProject, loading = false, loadFailed = false) }
            applyHistoryReset(hist)
            publishNow()
            syncSentryScope()
            if (hist.isRunning || freshSummary?.isRunning == true) {
                followCurrentSession(id)
            }
        }
    }

    fun loadEarlier() {
        val current = _chat.value
        val cursor = nextBefore
        if (!hasMore || loadingEarlier || cursor == null) {
            if (cursor == null && hasMore) {
                hasMore = false
                publishNow()
            }
            return
        }
        val id = current.sessionId
        val generation = pagingGeneration
        loadingEarlier = true
        earlierFailed = false
        publishNow()
        scope.launch {
            val result = runCatchingSuspend {
                core.loadSession(sessionId = id, limit = HISTORY_LIMIT, before = cursor)
            }
            if (_chat.value.sessionId != id || pagingGeneration != generation) return@launch
            loadingEarlier = false
            result.onSuccess { hist ->
                artifactLoader.putDiffs(hist.diffs)
                prependHistory(hist)
            }.onFailure {
                earlierFailed = true
                reportError(it)
            }
            publishNow()
        }
    }

    fun deleteSession(id: String) {
        if (!sessionsVm.markDeleting(id)) return
        val deletingCurrent = _chat.value.sessionId == id
        val currentProjectId = _chat.value.project?.id
        sessionsVm.removeDeleted(id)
        if (deletingCurrent) newChat(currentProjectId)

        scope.launch {
            val result = runCatchingSuspend { core.deleteSession(id) }
            sessionsVm.unmarkDeleting(id)
            if (result.isFailure) {
                result.exceptionOrNull()?.let(reportError)
                sessionsVm.refreshSessions()
            }
        }
    }

    fun addAttachments(uris: List<Uri>) {
        if (uris.isEmpty()) return
        val activeLimits = limits
        if (activeLimits == null) {
            emitNotice("Wait a moment while loading attachment limits.")
            return
        }
        val sessionId = _chat.value.sessionId
        val snapshotUris = _attachments.value.mapTo(HashSet()) { it.uri }
        val candidates = uris.distinct().filter { it !in snapshotUris }
        if (candidates.isEmpty()) return
        scope.launch {
            val describedList = withContext(Dispatchers.IO) {
                candidates.mapNotNull { uri -> describe(uri, activeLimits) }
            }
            if (_chat.value.sessionId != sessionId) return@launch
            val current = _attachments.value
            val existingUris = current.mapTo(HashSet()) { it.uri }
            val additions = ArrayList<PendingAttachment>()
            for (described in describedList) {
                if (!existingUris.add(described.uri)) continue
                if (described.size > activeLimits.maxAttachmentFileBytes) {
                    emitNotice("${described.name} exceeds the file size limit.")
                    continue
                }
                additions += described
            }
            if (additions.isEmpty()) return@launch
            val combined = current + additions
            val total = combined.sumOf { it.size }
            if (total > activeLimits.maxAttachmentTotalBytes) {
                emitNotice("Selected attachments exceed the total size limit.")
                return@launch
            }
            _attachments.value = combined
        }
    }

    fun removeAttachment(uri: Uri) {
        _attachments.value = _attachments.value.filterNot { it.uri == uri }
    }

    fun send(text: String): Boolean {
        val ui = _chat.value
        val workspaceUri = ui.workspaceUri
        val prompt = text.trim()
        val pending = _attachments.value
        if (ui.loading || !ui.canSend || (prompt.isEmpty() && pending.isEmpty())) return false
        val modelState = _modelUi.value
        val model = modelState.models.firstOrNull { it.id == modelState.selectedModelId } ?: modelState.models.firstOrNull()
        if (model == null) {
            emitNotice("Models are still loading.")
            return false
        }
        if (pending.any { it.isImage } && !model.vision) {
            emitNotice("${model.name} does not support image attachments.")
            return false
        }

        val sessionId = ui.sessionId
        val runId = "run-${UUID.randomUUID()}"
        val optimisticAttachments = pending.map { item ->
            AttachmentViewDto(
                name = item.name,
                isImage = item.isImage
            )
        }
        val userMsg = ChatMessageViewDto(
            id = "user-$runId",
            role = "user",
            ts = System.currentTimeMillis(),
            text = prompt.ifEmpty { null },
            attachments = optimisticAttachments
        )
        val previewUris = pending.map { it.uri.toString() }

        val previousJob = streamJob
        val wasStreaming = ui.streaming || previousJob?.isActive == true
        val hadPendingLocalTurn = turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING
        val hadPendingSend = turnPhase == TurnPhase.SENDING
        val nextPhase = if (pending.isEmpty()) TurnPhase.SENDING else TurnPhase.UPLOADING

        _attachments.value = emptyList()
        if (!wasStreaming) {
            val myGen = ++turnGeneration
            turnPhase = nextPhase
            optimisticUser = userMsg
            optimisticPreviewUris = previewUris
            activeMessage = null
            activeTurnUsage = null
            activeTurnCancelled = false
            queuedSteers = emptyList()
            publishNow()
            stopTracking()
            ui.project?.id?.let { projectId -> scope.launch { core.warmProject(projectId) } }
            streamJob = scope.launch {
                launchPromptTurn(
                    myGen = myGen,
                    sessionId = sessionId,
                    workspaceUri = workspaceUri,
                    prompt = prompt,
                    modelId = model.id,
                    thinkingEffort = modelState.thinkingEffort,
                    pending = pending,
                )
            }
            return true
        }

        if (hadPendingLocalTurn) {
            val myGen = ++turnGeneration
            historyJob?.cancel()
            publishJob?.cancel()
            ui.project?.id?.let { projectId -> scope.launch { core.warmProject(projectId) } }
            streamJob = scope.launch {
                previousJob?.cancel()
                if (hadPendingSend) {
                    runCatchingSuspend { core.cancelChat(sessionId) }
                }
                if (myGen != turnGeneration || _chat.value.sessionId != sessionId) return@launch
                optimisticUser = userMsg
                optimisticPreviewUris = previewUris
                activeMessage = null
                activeTurnUsage = null
                activeTurnCancelled = false
                queuedSteers = emptyList()
                turnPhase = nextPhase
                publishNow()
                launchPromptTurn(
                    myGen = myGen,
                    sessionId = sessionId,
                    workspaceUri = workspaceUri,
                    prompt = prompt,
                    modelId = model.id,
                    thinkingEffort = modelState.thinkingEffort,
                    pending = pending,
                )
            }
            return true
        }

        // Native pi prompt submission while streaming (disposition = "queued" or "started")
        val steerGen = turnGeneration
        val steerPrompt = prompt.ifEmpty { "Continue" }
        scope.launch {
            val uploaded = if (pending.isEmpty()) {
                emptyList()
            } else {
                runCatchingSuspend { uploadAttachments(workspaceUri, sessionId, pending) }
                    .getOrElse { error ->
                        if (steerGen == turnGeneration && _chat.value.sessionId == sessionId) {
                            _attachments.value = pending
                            reportError(error)
                        }
                        return@launch
                    }
            }
            if (steerGen != turnGeneration || _chat.value.sessionId != sessionId) return@launch
            val sendResult = runCatchingSuspend {
                core.sendChat(
                    ChatSendRequestDto(
                        sessionId = sessionId,
                        workspaceUri = workspaceUri,
                        text = steerPrompt,
                        attachments = uploaded,
                        model = model.id,
                        thinkingLevel = modelState.thinkingEffort
                    )
                )
            }
            if (steerGen != turnGeneration || _chat.value.sessionId != sessionId) return@launch
            val sendRes = sendResult.getOrElse { error ->
                _attachments.value = pending
                reportError(error)
                return@launch
            }
            if (sendRes.disposition == "queued" || sendRes.disposition == "handled") {
                return@launch
            }
            // Prior server run already settled and pi started this new prompt: close
            // leftover local turn and attach to the active stream via turn_sync.
            ++turnGeneration
            if (previousJob?.isActive == true) {
                withTimeoutOrNull(STEER_SETTLE_TIMEOUT_MS) {
                    previousJob.join()
                }
            }
            previousJob?.cancel()
            if (activeMessage != null || optimisticUser != null) {
                finalizeActiveTurn(aborted = false)
            }
            if (_chat.value.sessionId != sessionId) return@launch
            turnPhase = TurnPhase.SENDING
            optimisticUser = userMsg.copy(
                attachments = uploaded.map { ref ->
                    AttachmentViewDto(
                        name = ref.name,
                        uploadKey = ref.uploadKey,
                        mime = ref.mime,
                        isImage = ref.mime.startsWith("image/")
                    )
                }
            )
            optimisticPreviewUris = previewUris
            activeMessage = null
            activeTurnUsage = null
            activeTurnCancelled = false
            queuedSteers = emptyList()
            publishNow()
            followCurrentSession(sessionId)
        }
        return true
    }

    private suspend fun launchPromptTurn(
        myGen: Int,
        sessionId: String,
        workspaceUri: String,
        prompt: String,
        modelId: String,
        thinkingEffort: String,
        pending: List<PendingAttachment>,
    ) {
        val uploaded = if (pending.isEmpty()) {
            emptyList()
        } else {
            runCatchingSuspend { uploadAttachments(workspaceUri, sessionId, pending) }
                .getOrElse { error ->
                    if (myGen == turnGeneration && _chat.value.sessionId == sessionId) {
                        turnPhase = TurnPhase.IDLE
                        optimisticUser = null
                        optimisticPreviewUris = emptyList()
                        _attachments.value = pending
                        publishNow()
                        reportError(error)
                    }
                    return
                }
        }

        if (myGen != turnGeneration || _chat.value.sessionId != sessionId) return
        if (uploaded.isNotEmpty()) {
            optimisticUser = optimisticUser?.copy(
                attachments = uploaded.map { ref ->
                    AttachmentViewDto(
                        name = ref.name,
                        uploadKey = ref.uploadKey,
                        mime = ref.mime,
                        isImage = ref.mime.startsWith("image/")
                    )
                }
            )
        }
        turnPhase = TurnPhase.SENDING
        collectChatStream(
            myGen = myGen,
            sessionId = sessionId,
            workspaceUri = workspaceUri,
            prompt = prompt,
            uploaded = uploaded,
            pending = pending,
            modelId = modelId,
            thinkingEffort = thinkingEffort,
        )
    }

    private suspend fun collectChatStream(
        myGen: Int,
        sessionId: String,
        workspaceUri: String,
        prompt: String,
        uploaded: List<AttachmentRefDto>,
        pending: List<PendingAttachment>,
        modelId: String,
        thinkingEffort: String,
    ) {
        var firstFrameMarked = false
        val req = ChatSendRequestDto(
            sessionId = sessionId,
            workspaceUri = workspaceUri,
            text = prompt,
            attachments = uploaded,
            model = modelId,
            thinkingLevel = thinkingEffort
        )

        val result = runCatchingSuspend {
            core.streamChatView(req).collect { ev ->
                if (myGen != turnGeneration || _chat.value.sessionId != sessionId) return@collect
                if (!firstFrameMarked) {
                    firstFrameMarked = true
                    onFirstFrame(sessionId, workspaceUri)
                }
                handleUiStreamEvent(sessionId, ev)
            }
        }

        if (myGen != turnGeneration || _chat.value.sessionId != sessionId) return
        if (result.isFailure) {
            val err = result.exceptionOrNull()
            if (turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING) {
                turnPhase = TurnPhase.IDLE
                optimisticUser = null
                optimisticPreviewUris = emptyList()
                _attachments.value = pending
                publishNow()
            } else {
                finalizeActiveTurn(aborted = false)
            }
            err?.let(reportError)
        } else if (activeMessage != null || turnPhase != TurnPhase.IDLE) {
            finalizeActiveTurn(aborted = activeTurnCancelled)
        }
        sessionsVm.markIdle(sessionId)
        onRefreshBudget()
    }

    fun stop() {
        val id = _chat.value.sessionId
        val cancelGen = turnGeneration
        if (turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING) {
            val wasSending = turnPhase == TurnPhase.SENDING
            turnGeneration += 1
            turnPhase = TurnPhase.IDLE
            streamJob?.cancel()
            optimisticUser = null
            optimisticPreviewUris = emptyList()
            activeMessage = null
            activeTurnUsage = null
            queuedSteers = emptyList()
            publishNow()
            sessionsVm.markIdle(id)
            if (wasSending) {
                scope.launch { runCatchingSuspend { core.cancelChat(id) } }
            }
            return
        }
        scope.launch {
            runCatchingSuspend { core.cancelChat(id) }.onFailure(reportError)
        }
        scope.launch {
            delay(CANCEL_TIMEOUT_MS)
            if (turnGeneration == cancelGen && _chat.value.sessionId == id && _chat.value.streaming) {
                streamJob?.cancel()
                activeTurnCancelled = true
                finalizeActiveTurn(aborted = true)
                sessionsVm.markIdle(id)
            }
        }
    }

    fun handleSessionUpdated(event: UserEvent.SessionUpdated) {
        val ui = _chat.value
        if (event.session.id == ui.sessionId && streamJob?.isActive != true && !ui.loading) {
            if (event.session.isRunning) {
                followCurrentSession(event.session.id)
            }
        }
    }

    fun handleSessionDeleted(event: UserEvent.SessionDeleted) {
        if (_chat.value.sessionId == event.sessionId) newChat()
    }

    fun handleResyncRequired() {
        val ui = _chat.value
        if (streamJob?.isActive != true && !ui.loading && (committedMessages.isNotEmpty() || ui.loadFailed)) {
            openSession(ui.sessionId, force = true)
        }
    }

    suspend fun startDictation(onEvent: (DictationEvent) -> Unit): Result<Unit> =
        runCatchingSuspend { core.dictationStart(onEvent) }

    fun pushDictationPcm(pcm16: ByteArray) = core.dictationPushPcm(pcm16)
    fun stopDictation() = core.dictationStop()
    fun cancelDictation() = core.dictationCancel()

    fun shutdown() {
        core.dictationCancel()
        stopTracking()
    }

    private fun describe(uri: Uri, activeLimits: ClientLimitsDto): PendingAttachment? = runCatching {
        var name = uri.lastPathSegment ?: "file"
        var size = -1L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIndex >= 0) cursor.getString(nameIndex)?.let { name = it }
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) size = cursor.getLong(sizeIndex)
            }
        }
        if (size < 0) size = resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
        if (size < 0) resolver.openInputStream(uri)?.use { } ?: return null
        val mime = resolver.getType(uri)?.lowercase() ?: ""
        val ext = name.substringAfterLast('.', "").lowercase()
        val isImage = activeLimits.imageExtensions.any { it.equals(ext, ignoreCase = true) } || mime.startsWith("image/")
        PendingAttachment(uri, name, size.coerceAtLeast(0), isImage)
    }.getOrNull()

    private suspend fun uploadAttachments(
        workspaceUri: String,
        sessionId: String,
        items: List<PendingAttachment>,
    ): List<AttachmentRefDto> {
        if (items.isEmpty()) return emptyList()
        val activeLimits = limits ?: throw apiError(-1, "Attachment limits are not loaded yet.")
        return withContext(Dispatchers.IO) {
            uploadDir.mkdirs()
            var totalBytes = 0L
            val out = ArrayList<AttachmentRefDto>(items.size)
            val buffer = ByteArray(64 * 1024)
            for (item in items) {
                val tempFile = File(uploadDir, "up-${UUID.randomUUID()}.bin")
                try {
                    val input = resolver.openInputStream(item.uri)
                        ?: throw apiError(-1, "Unable to read ${item.name}.")
                    var fileBytes = 0L
                    input.use { src ->
                        tempFile.outputStream().use { dst ->
                            while (true) {
                                val read = src.read(buffer)
                                if (read <= 0) break
                                fileBytes += read
                                if (fileBytes > activeLimits.maxAttachmentFileBytes) {
                                    throw apiError(413, "${item.name} exceeds the file size limit.")
                                }
                                totalBytes += read
                                if (totalBytes > activeLimits.maxAttachmentTotalBytes) {
                                    throw apiError(413, "Attachments exceed the total size limit.")
                                }
                                dst.write(buffer, 0, read)
                            }
                        }
                    }
                    val ext = item.name.substringAfterLast('.', "").lowercase()
                    val mimeType = resolver.getType(item.uri)?.takeIf { it.isNotBlank() }
                        ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                        ?: "application/octet-stream"
                    val ref = core.uploadFile(workspaceUri, sessionId, tempFile.absolutePath, mimeType, item.name)
                    artifactLoader.cacheUploadFile(workspaceUri, ref.uploadKey, tempFile)
                    out += AttachmentRefDto(
                        uploadKey = ref.uploadKey,
                        name = ref.name,
                        mime = ref.mime,
                        sizeBytes = ref.sizeBytes,
                        width = ref.width,
                        height = ref.height
                    )
                } finally {
                    runCatching { tempFile.delete() }
                }
            }
            out
        }
    }

    private fun followCurrentSession(sessionId: String) {
        stopTracking()
        streamJob = scope.launch {
            var sawTurnDone = false
            val result = runCatchingSuspend {
                core.attachChatViewStream(sessionId).collect { ev ->
                    if (_chat.value.sessionId != sessionId) return@collect
                    if (ev is UiStreamEvent.TurnDone) sawTurnDone = true
                    handleUiStreamEvent(sessionId, ev)
                }
            }
            if (_chat.value.sessionId != sessionId) return@launch
            if (result.isFailure) {
                result.exceptionOrNull()?.let(reportError)
            }
            if (activeMessage != null || turnPhase != TurnPhase.IDLE) {
                finalizeActiveTurn(aborted = activeTurnCancelled)
            }
            if (result.isSuccess && !sawTurnDone) {
                val hist = runCatchingSuspend { core.loadSession(sessionId = sessionId, limit = HISTORY_LIMIT) }.getOrNull()
                if (hist != null && _chat.value.sessionId == sessionId) {
                    applyHistoryReset(hist)
                    publishNow()
                }
            }
            sessionsVm.markIdle(sessionId)
            onRefreshBudget()
        }
    }

    private fun resetSessionState() {
        committedMessages.clear()
        committedRows = emptyList()
        optimisticUser = null
        optimisticPreviewUris = emptyList()
        activeMessage = null
        activeTurnUsage = null
        activeTurnCancelled = false
        queuedSteers = emptyList()
        turnPhase = TurnPhase.IDLE
        nextBefore = null
        hasMore = false
        sessionUsage = SessionTokenUsage.ZERO
    }

    private fun applyHistoryReset(hist: SessionHistoryResponseDto) {
        artifactLoader.putDiffs(hist.diffs)
        committedMessages.clear()
        committedMessages.addAll(hist.messages)
        committedRows = committedMessages.flatMap { rowsOf(it) }
        optimisticUser = null
        optimisticPreviewUris = emptyList()
        activeMessage = null
        activeTurnUsage = null
        activeTurnCancelled = false
        queuedSteers = emptyList()
        turnPhase = if (hist.isRunning) TurnPhase.STREAMING else TurnPhase.IDLE
        nextBefore = hist.nextBefore
        hasMore = hist.hasMore
        hist.latestUsage?.let { sessionUsage = SessionTokenUsage.from(it) }
    }

    private fun prependHistory(hist: SessionHistoryResponseDto) {
        if (hist.messages.isNotEmpty()) {
            val existingIds = committedMessages.mapTo(HashSet()) { it.id }
            val fresh = hist.messages.filter { existingIds.add(it.id) }
            if (fresh.isNotEmpty()) {
                committedMessages.addAll(0, fresh)
                committedRows = fresh.flatMap { rowsOf(it) } + committedRows
            }
        }
        hasMore = hist.hasMore
        nextBefore = hist.nextBefore
    }

    private fun commitOptimisticUserIfPresent() {
        val pendingUser = optimisticUser ?: return
        val existingIds = committedMessages.mapTo(HashSet()) { it.id }
        if (existingIds.add(pendingUser.id)) {
            committedMessages.add(pendingUser)
            committedRows = committedRows + rowsOf(pendingUser, previewUris = optimisticPreviewUris)
        }
        optimisticUser = null
        optimisticPreviewUris = emptyList()
    }

    private fun ensureActiveMessage(): ChatMessageViewDto {
        activeMessage?.let { return it }
        val created = ChatMessageViewDto(
            id = "bot-${System.currentTimeMillis()}",
            role = "assistant",
            ts = System.currentTimeMillis(),
            streaming = true
        )
        activeMessage = created
        return created
    }

    private fun handleUiStreamEvent(sessionId: String, ev: UiStreamEvent) {
        if (_chat.value.sessionId != sessionId) return
        when (ev) {
            is UiStreamEvent.TurnSync -> {
                artifactLoader.putDiffs(ev.diffs)
                val incoming = ev.messages
                val anchorIdx = incoming.firstOrNull()?.let { first ->
                    committedMessages.indexOfFirst { it.id == first.id }
                } ?: -1
                if (anchorIdx > 0) {
                    val prefix = committedMessages.subList(0, anchorIdx).toList()
                    committedMessages.clear()
                    committedMessages.addAll(prefix)
                    committedMessages.addAll(incoming)
                } else {
                    committedMessages.clear()
                    committedMessages.addAll(incoming)
                }
                committedRows = committedMessages.flatMap { rowsOf(it) }
                val pending = optimisticUser
                if (pending != null && incoming.takeLast(2).any { it.role == "user" && (it.text ?: "") == (pending.text ?: "") }) {
                    optimisticUser = null
                    optimisticPreviewUris = emptyList()
                }
                activeMessage = ev.activeTurn
                queuedSteers = ev.steering
                turnPhase = if (ev.isRunning) TurnPhase.STREAMING else TurnPhase.IDLE
                publishNow()
            }

            is UiStreamEvent.TurnStart -> {
                val hadAssistantActivity = activeMessage?.items?.any { item ->
                    item !is MessageItemView.Work
                } == true || !activeMessage?.notice.isNullOrBlank() || !activeMessage?.error.isNullOrBlank()
                if (hadAssistantActivity) {
                    finalizeActiveTurn(aborted = false)
                }
                turnPhase = TurnPhase.STREAMING
                activeTurnCancelled = false
                activeTurnUsage = null
                activeMessage = ChatMessageViewDto(
                    id = ev.messageId,
                    role = "assistant",
                    ts = ev.ts,
                    items = listOf(MessageItemView.Work(id = ev.workId, active = true)),
                    streaming = true
                )
                publishNow()
            }

            is UiStreamEvent.UserCommitted -> {
                val hadAssistantActivity = activeMessage?.items?.any { item ->
                    item !is MessageItemView.Work
                } == true || !activeMessage?.notice.isNullOrBlank() || !activeMessage?.error.isNullOrBlank()
                if (hadAssistantActivity) {
                    finalizeActiveTurn(aborted = false)
                }
                if (optimisticUser != null) {
                    commitOptimisticUserIfPresent()
                } else {
                    ev.message?.let { serverMsg ->
                        if (committedMessages.none { it.id == serverMsg.id }) {
                            committedMessages.add(serverMsg)
                            committedRows = committedRows + rowsOf(serverMsg)
                        }
                    }
                }
                publishNow()
            }

            is UiStreamEvent.QueueUpdated -> {
                queuedSteers = ev.steering
                publishNow()
            }

            is UiStreamEvent.ItemDelta -> {
                turnPhase = TurnPhase.STREAMING
                val base = ensureActiveMessage()
                val nextItems = base.items.mapTo(ArrayList(base.items.size + 1)) { item ->
                    if (ev.itemType == "text") {
                        when (item) {
                            is MessageItemView.Work -> item.copy(active = false)
                            is MessageItemView.Reasoning -> item.copy(active = false)
                            else -> item
                        }
                    } else {
                        item
                    }
                }
                val idx = nextItems.indexOfFirst { item ->
                    when (item) {
                        is MessageItemView.Reasoning -> ev.itemType == "reasoning" && item.id == ev.itemId
                        is MessageItemView.Text -> ev.itemType == "text" && item.id == ev.itemId
                        else -> false
                    }
                }
                if (idx >= 0) {
                    nextItems[idx] = when (val existing = nextItems[idx]) {
                        is MessageItemView.Reasoning -> existing.copy(text = existing.text + ev.delta, active = true)
                        is MessageItemView.Text -> existing.copy(text = existing.text + ev.delta)
                        else -> existing
                    }
                } else {
                    nextItems += if (ev.itemType == "reasoning") {
                        MessageItemView.Reasoning(id = ev.itemId, text = ev.delta, active = true)
                    } else {
                        MessageItemView.Text(id = ev.itemId, text = ev.delta)
                    }
                }
                activeMessage = base.copy(items = nextItems)
                publishSoon()
            }

            is UiStreamEvent.ItemUpsert -> {
                turnPhase = TurnPhase.STREAMING
                val base = ensureActiveMessage()
                val nextItems = base.items.toMutableList()
                if (ev.workActive == true && nextItems.none { it is MessageItemView.Work && it.active }) {
                    nextItems += MessageItemView.Work(id = "work-${nextItems.size}", active = true)
                }
                val idx = nextItems.indexOfFirst { itemId(it) == itemId(ev.item) }
                if (idx >= 0) {
                    nextItems[idx] = ev.item
                } else {
                    nextItems += ev.item
                }
                activeMessage = base.copy(
                    items = nextItems,
                    notice = ev.notice ?: base.notice,
                    error = ev.error ?: base.error
                )
                publishSoon()
            }

            is UiStreamEvent.DiffReady -> {
                artifactLoader.putDiff(ev.toolCallId, ev.diff)
            }

            is UiStreamEvent.FileWritten -> {
                onFileWritten(ev.path)
            }

            is UiStreamEvent.UsageUpdated -> {
                activeTurnUsage = ev.usage
                sessionUsage = SessionTokenUsage.from(ev.usage)
                publishSoon()
            }

            is UiStreamEvent.TurnNotice -> {
                activeMessage = ensureActiveMessage().copy(notice = ev.notice)
                publishSoon()
            }

            is UiStreamEvent.TurnError -> {
                emitNotice(ev.message)
                val base = ensureActiveMessage()
                if (base.error == null) {
                    activeMessage = base.copy(error = ev.message)
                }
                publishNow()
            }

            is UiStreamEvent.TurnDone -> {
                finalizeActiveTurn(aborted = ev.aborted)
            }
        }
    }

    private fun finalizeActiveTurn(aborted: Boolean) {
        commitOptimisticUserIfPresent()
        val msg = activeMessage
        if (msg != null) {
            val closedItems = msg.items.map { item ->
                when (item) {
                    is MessageItemView.Work -> item.copy(active = false, stopped = aborted)
                    is MessageItemView.Reasoning -> item.copy(active = false)
                    else -> item
                }
            }
            val finished = msg.copy(items = closedItems, streaming = false)
            if (finished.items.isNotEmpty() || !finished.error.isNullOrBlank() || !finished.notice.isNullOrBlank()) {
                val existingIds = committedMessages.mapTo(HashSet()) { it.id }
                if (existingIds.add(finished.id)) {
                    committedMessages.add(finished)
                    committedRows = committedRows + rowsOf(finished, cancelled = aborted || activeTurnCancelled)
                }
            }
        }
        activeMessage = null
        activeTurnCancelled = false
        queuedSteers = emptyList()
        turnPhase = TurnPhase.IDLE
        sessionsVm.scheduleRefreshSessions()
        publishNow()
    }

    private fun itemId(item: MessageItemView): String = when (item) {
        is MessageItemView.Work -> item.id
        is MessageItemView.Reasoning -> item.id
        is MessageItemView.ToolCall -> item.id
        is MessageItemView.Text -> item.id
        is MessageItemView.Compacted -> item.id
    }

    private fun onFirstFrame(sessionId: String, workspaceUri: String) {
        val nowMillis = System.currentTimeMillis()
        scope.launch {
            sessionsVm.ensureLiveSession(sessionId, workspaceUri, nowMillis)
        }
    }

    private fun stopTracking() {
        historyJob?.cancel()
        streamJob?.cancel()
        publishJob?.cancel()
    }

    private fun resetPaging() {
        pagingGeneration += 1
        loadingEarlier = false
        earlierFailed = false
    }

    private fun publishSoon() {
        if (publishJob?.isActive == true) return
        publishJob = scope.launch {
            delay(PUBLISH_INTERVAL_MS)
            publish()
        }
    }

    private fun publishNow() {
        publishJob?.cancel()
        publish()
    }

    private fun publish() {
        val currentMsg = activeMessage
        val isPendingLocal = turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING
        val rows = buildList(committedRows.size + 8) {
            if (hasMore) add(EarlierRow(loadingEarlier, earlierFailed))
            addAll(committedRows)
            optimisticUser?.let { addAll(rowsOf(it, previewUris = optimisticPreviewUris)) }
            when {
                currentMsg != null -> addAll(rowsOf(currentMsg, cancelled = activeTurnCancelled))
                isPendingLocal -> addAll(
                    rowsOf(
                        ChatMessageViewDto(
                            id = "pending-assistant",
                            role = "assistant",
                            ts = System.currentTimeMillis(),
                            streaming = true
                        )
                    )
                )
            }
            queuedSteers.forEachIndexed { idx, steerText ->
                add(QueuedRow(key = "queued:$idx", text = steerText))
            }
        }
        val isStreaming = (currentMsg?.streaming == true) || isPendingLocal
        val hasUser = optimisticUser != null || committedMessages.any { it.role == "user" }
        val usage = activeTurnUsage?.let(SessionTokenUsage::from) ?: sessionUsage
        _chat.update {
            it.copy(
                rows = rows,
                streaming = isStreaming,
                projectLocked = hasUser,
                usage = usage
            )
        }
    }

    private fun resolveThinkingEffort(model: ModelOptionDto, preferred: String?): String {
        if (model.thinkingLevels.isEmpty()) return "low"
        if (!preferred.isNullOrBlank()) {
            model.thinkingLevels.firstOrNull { it.equals(preferred, ignoreCase = true) }?.let { return it }
        }
        return model.defaultThinkingEffort
    }

    private fun newSessionId(): String = UUID.randomUUID().toString()

    private companion object {
        const val HISTORY_LIMIT = 200
        const val PUBLISH_INTERVAL_MS = 16L
        const val CANCEL_TIMEOUT_MS = 4000L
        const val STEER_SETTLE_TIMEOUT_MS = 1500L
    }
}
