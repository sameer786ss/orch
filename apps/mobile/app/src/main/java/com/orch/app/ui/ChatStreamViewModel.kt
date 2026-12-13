package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.protocol.AttachmentRefDto
import com.orch.app.protocol.AttachmentViewDto
import com.orch.app.protocol.ChatMessageViewDto
import com.orch.app.protocol.ChatSendRequestDto
import com.orch.app.protocol.ChatSessionActionRequestDto
import com.orch.app.protocol.ClientLimitsDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.MessageRole
import com.orch.app.protocol.ModelOptionDto
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.ProjectDto
import com.orch.app.protocol.PromptDisposition
import com.orch.app.protocol.ThinkingLevel
import com.orch.app.protocol.UiStreamEvent
import com.orch.app.protocol.UpdateSessionModelRequestDto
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
import java.io.File
import java.util.UUID

class ChatStreamViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val preferences: OrchPreferences,
    private val artifactLoader: ArtifactLoader,
    resolver: ContentResolver,
    uploadDir: File,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val chatState: MutableStateFlow<ChatUi>,
    private val sessionsVm: SessionsViewModel,
    private val findProjectForWorkspace: (String?, List<ProjectDto>) -> ProjectDto?,
    private val loadProjects: suspend () -> List<ProjectDto>?,
    private val onRefreshBudget: () -> Unit,
    onFileWritten: (String?) -> Unit,
    private val onWorkspaceChanged: (String) -> Unit,
    private val onSessionProjectResolved: (String?) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val reportError: (Throwable) -> Unit
) {
    private val uploader = ChatAttachmentUploader(core, artifactLoader, resolver, uploadDir)
    private val buffer = ChatTurnBuffer(
        artifactLoader = artifactLoader,
        onFileWritten = onFileWritten,
        emitNotice = emitNotice,
        onScheduleSessionsRefresh = sessionsVm::scheduleRefreshSessions
    )

    private val _modelUi = MutableStateFlow(ModelUi())
    val modelUi: StateFlow<ModelUi> = _modelUi.asStateFlow()

    val chat: StateFlow<ChatUi> = chatState.asStateFlow()

    private val _attachments = MutableStateFlow<List<PendingAttachment>>(emptyList())
    val attachments: StateFlow<List<PendingAttachment>> = _attachments.asStateFlow()

    private var limits: ClientLimitsDto? = null
    private var pagingGeneration = 0
    private var turnGeneration = 0

    private var streamJob: Job? = null
    private var historyJob: Job? = null
    private var publishJob: Job? = null

    private fun syncSentryScope() {
        val chatSnapshot = chatState.value
        val modelState = _modelUi.value
        Sentry.configureScope { s ->
            s.setTag("orch.session_id", chatSnapshot.sessionId)
            s.setTag("orch.workspace", chatSnapshot.workspaceUri)
            chatSnapshot.project?.id?.let { s.setTag("orch.project_id", it) } ?: s.removeTag("orch.project_id")
            if (modelState.selectedModelId.isNotBlank()) {
                s.setTag("orch.model", modelState.selectedModelId)
            }
            s.setTag("orch.thinking_effort", modelState.thinkingEffort.wireName)
            s.setContexts(
                "orch_session",
                mapOf(
                    "session_id" to chatSnapshot.sessionId,
                    "workspace" to chatSnapshot.workspaceUri,
                    "project_id" to (chatSnapshot.project?.id ?: ""),
                    "model" to modelState.selectedModelId,
                    "thinking_effort" to modelState.thinkingEffort.wireName,
                    "context_tokens" to chatSnapshot.usage.contextTokens,
                    "input_tokens" to chatSnapshot.usage.inputTokens,
                    "output_tokens" to chatSnapshot.usage.outputTokens,
                    "cached_tokens" to chatSnapshot.usage.cachedTokens,
                    "reasoning_tokens" to chatSnapshot.usage.reasoningTokens
                )
            )
        }
    }

    fun setLimits(next: ClientLimitsDto) {
        limits = next
    }

    fun applyModels(list: List<ModelOptionDto>, savedModelId: String?, savedEffort: ThinkingLevel?) {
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
        val activeSessionId = chatState.value.sessionId
        val isPersistedSession = chatState.value.projectLocked ||
            workspaceState.value.sessions.any { it.id == activeSessionId }
        scope.launch {
            preferences.setModelId(model.id)
            preferences.setThinkingEffort(nextEffort)
            if (isPersistedSession) {
                runCatchingSuspend {
                    core.api.updateSessionModel(
                        id = activeSessionId,
                        req = UpdateSessionModelRequestDto(model = model.id, thinkingLevel = nextEffort)
                    )
                }
            }
        }
    }

    fun selectThinkingEffort(effort: ThinkingLevel) {
        val current = _modelUi.value
        val model = current.models.firstOrNull { it.id == current.selectedModelId } ?: return
        val resolved = resolveThinkingEffort(model, effort)
        _modelUi.value = current.copy(thinkingEffort = resolved)
        syncSentryScope()
        val activeSessionId = chatState.value.sessionId
        val isPersistedSession = chatState.value.projectLocked ||
            workspaceState.value.sessions.any { it.id == activeSessionId }
        scope.launch {
            preferences.setThinkingEffort(resolved)
            if (isPersistedSession) {
                runCatchingSuspend {
                    core.api.updateSessionModel(
                        id = activeSessionId,
                        req = UpdateSessionModelRequestDto(thinkingLevel = resolved)
                    )
                }
            }
        }
    }

    fun onActiveProjectChanged(project: ProjectDto?) {
        if (!chatState.value.projectLocked) {
            chatState.update { it.copy(project = project) }
            syncSentryScope()
        }
    }

    fun onProjectDeleted(deletedProjectId: String, nextProject: ProjectDto?) {
        val current = chatState.value
        if (current.project?.id == deletedProjectId) {
            if (current.projectLocked) {
                newChat(nextProject?.id)
            } else {
                chatState.update { it.copy(project = nextProject) }
                syncSentryScope()
            }
        }
    }

    fun newChat(projectId: String? = workspaceState.value.activeProjectId) {
        stopTracking()
        val nextId = newSessionId()
        buffer.reset()
        resetPaging()
        val resolvedProject = projectId?.let { id ->
            workspaceState.value.projects.firstOrNull { it.id == id }
        }
        onSessionProjectResolved(resolvedProject?.id)
        val nextChat = ChatUi(sessionId = nextId, project = resolvedProject)
        onWorkspaceChanged(nextChat.workspaceUri)
        chatState.value = nextChat
        _attachments.value = emptyList()
        syncSentryScope()
    }

    fun openSession(id: String, force: Boolean = false) {
        val sameSession = id == chatState.value.sessionId
        if (!force && sameSession && chatState.value.rows.isNotEmpty()) return
        stopTracking()
        buffer.reset()
        resetPaging()
        if (!sameSession) _attachments.value = emptyList()
        val summary = workspaceState.value.sessions.firstOrNull { it.id == id }
        val initialProject = findProjectForWorkspace(summary?.workspaceUri, workspaceState.value.projects)
            ?: chatState.value.project.takeIf { sameSession }
        onSessionProjectResolved(initialProject?.id)
        buffer.sessionUsage = summary?.let(SessionTokenUsage::from) ?: SessionTokenUsage.ZERO
        val nextChat = ChatUi(
            sessionId = id,
            loading = true,
            project = initialProject,
            usage = buffer.sessionUsage
        )
        onWorkspaceChanged(nextChat.workspaceUri)
        chatState.value = nextChat
        syncSentryScope()
        historyJob = scope.launch {
            val loadedDeferred = async {
                runCatchingSuspend { core.api.sessionHistory(id = id, limit = HISTORY_LIMIT) }
            }
            val listDeferred = async { sessionsVm.loadSessions() }
            val projectsDeferred = async {
                val ws = workspaceState.value
                if (ws.projects.isEmpty() || ws.projectsFailed) loadProjects() else ws.projects
            }
            val hist = loadedDeferred.await().getOrElse {
                reportError(it)
                chatState.update { state -> state.copy(loading = false, loadFailed = true) }
                return@launch
            }
            val freshSummary = listDeferred.await()?.firstOrNull { it.id == id } ?: summary
            freshSummary?.let {
                buffer.sessionUsage = SessionTokenUsage.from(it)
                syncModelFromSummary(it.model, it.thinkingLevel)
            }
            val projectList = projectsDeferred.await() ?: workspaceState.value.projects
            val matchedProject = findProjectForWorkspace(freshSummary?.workspaceUri, projectList)
                ?: chatState.value.project
            onSessionProjectResolved(matchedProject?.id)
            onWorkspaceChanged(matchedProject?.workspaceUri ?: OrchConstants.CLOUD_SCRATCH_WORKSPACE)
            chatState.update { state -> state.copy(project = matchedProject, loading = false, loadFailed = false) }
            buffer.applyHistoryReset(hist)
            publishNow()
            syncSentryScope()
            if (hist.isRunning || freshSummary?.isRunning == true) {
                followCurrentSession(id, includeHistory = false)
            }
        }
    }

    private fun syncModelFromSummary(modelId: String, level: ThinkingLevel) {
        val current = _modelUi.value
        val matched = current.models.firstOrNull { it.id == modelId } ?: return
        val resolved = resolveThinkingEffort(matched, level)
        if (current.selectedModelId != matched.id || current.thinkingEffort != resolved) {
            _modelUi.value = current.copy(selectedModelId = matched.id, thinkingEffort = resolved)
        }
    }

    fun loadEarlier() {
        val current = chatState.value
        val cursor = buffer.nextBefore
        if (!buffer.hasMore || buffer.loadingEarlier || cursor == null) {
            if (cursor == null && buffer.hasMore) {
                buffer.hasMore = false
                publishNow()
            }
            return
        }
        val id = current.sessionId
        val generation = pagingGeneration
        buffer.loadingEarlier = true
        buffer.earlierFailed = false
        publishNow()
        scope.launch {
            val result = runCatchingSuspend {
                core.api.sessionHistory(id = id, limit = HISTORY_LIMIT, before = cursor)
            }
            if (chatState.value.sessionId != id || pagingGeneration != generation) return@launch
            buffer.loadingEarlier = false
            result.onSuccess { hist ->
                artifactLoader.putDiffs(hist.diffs)
                buffer.prependHistory(hist)
            }.onFailure {
                buffer.earlierFailed = true
                reportError(it)
            }
            publishNow()
        }
    }

    fun deleteSession(id: String) {
        if (!sessionsVm.markDeleting(id)) return
        val deletingCurrent = chatState.value.sessionId == id
        val currentProjectId = chatState.value.project?.id
        sessionsVm.removeDeleted(id)
        if (deletingCurrent) newChat(currentProjectId)

        scope.launch {
            val result = runCatchingSuspend { core.api.deleteSession(id) }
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
        val sessionId = chatState.value.sessionId
        val snapshotUris = _attachments.value.mapTo(HashSet()) { it.uri }
        val candidates = uris.distinct().filter { it !in snapshotUris }
        if (candidates.isEmpty()) return
        scope.launch {
            val describedList = withContext(Dispatchers.IO) {
                candidates.mapNotNull { uri -> uploader.describe(uri, activeLimits) }
            }
            if (chatState.value.sessionId != sessionId) return@launch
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
        val ui = chatState.value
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
        val clientMessageId = "msg-${UUID.randomUUID()}"
        val optimisticAttachments = pending.map { item ->
            AttachmentViewDto(name = item.name, isImage = item.isImage)
        }
        val userMsg = ChatMessageViewDto(
            id = clientMessageId,
            role = MessageRole.USER,
            ts = System.currentTimeMillis(),
            text = prompt.ifEmpty { null },
            attachments = optimisticAttachments
        )
        val previewUris = pending.map { it.uri.toString() }

        val previousJob = streamJob
        val wasStreaming = ui.streaming || previousJob?.isActive == true
        val hadPendingLocalTurn = buffer.turnPhase == TurnPhase.UPLOADING || buffer.turnPhase == TurnPhase.SENDING
        val hadPendingSend = buffer.turnPhase == TurnPhase.SENDING
        val nextPhase = if (pending.isEmpty()) TurnPhase.SENDING else TurnPhase.UPLOADING

        _attachments.value = emptyList()
        if (!wasStreaming) {
            val myGen = ++turnGeneration
            beginOptimisticTurn(userMsg, previewUris, nextPhase)
            stopTracking()
            ui.project?.id?.let { projectId -> scope.launch { runCatchingSuspend { core.api.warmProject(projectId) } } }
            streamJob = scope.launch {
                launchPromptTurn(
                    myGen = myGen,
                    sessionId = sessionId,
                    workspaceUri = workspaceUri,
                    prompt = prompt,
                    clientMessageId = clientMessageId,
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
            ui.project?.id?.let { projectId -> scope.launch { runCatchingSuspend { core.api.warmProject(projectId) } } }
            streamJob = scope.launch {
                previousJob?.cancel()
                if (hadPendingSend) {
                    runCatchingSuspend { core.api.abortChat(ChatSessionActionRequestDto(sessionId = sessionId)) }
                }
                if (myGen != turnGeneration || chatState.value.sessionId != sessionId) return@launch
                beginOptimisticTurn(userMsg, previewUris, nextPhase)
                launchPromptTurn(
                    myGen = myGen,
                    sessionId = sessionId,
                    workspaceUri = workspaceUri,
                    prompt = prompt,
                    clientMessageId = clientMessageId,
                    modelId = model.id,
                    thinkingEffort = modelState.thinkingEffort,
                    pending = pending,
                )
            }
            return true
        }

        // Native pi prompt submission while streaming (disposition = QUEUED / HANDLED / STARTED)
        val steerGen = turnGeneration
        val steerPrompt = prompt.ifEmpty { "Continue" }
        scope.launch {
            val uploaded = if (pending.isEmpty()) {
                emptyList()
            } else {
                val activeLimits = limits ?: run {
                    reportError(apiError(-1, "Attachment limits are not loaded yet."))
                    return@launch
                }
                runCatchingSuspend { uploader.upload(workspaceUri, sessionId, pending, activeLimits) }
                    .getOrElse { error ->
                        if (steerGen == turnGeneration && chatState.value.sessionId == sessionId) {
                            _attachments.value = pending
                            reportError(error)
                        }
                        return@launch
                    }
            }
            if (steerGen != turnGeneration || chatState.value.sessionId != sessionId) return@launch
            val sendResult = runCatchingSuspend {
                core.api.sendChat(
                    ChatSendRequestDto(
                        sessionId = sessionId,
                        workspaceUri = workspaceUri,
                        text = steerPrompt,
                        attachments = uploaded,
                        model = model.id,
                        thinkingLevel = modelState.thinkingEffort,
                        clientMessageId = clientMessageId
                    )
                )
            }
            if (steerGen != turnGeneration || chatState.value.sessionId != sessionId) return@launch
            val sendRes = sendResult.getOrElse { error ->
                _attachments.value = pending
                reportError(error)
                return@launch
            }
            if (sendRes.disposition == PromptDisposition.QUEUED || sendRes.disposition == PromptDisposition.HANDLED) {
                return@launch
            }
            ++turnGeneration
            if (previousJob?.isActive == true) {
                withTimeoutOrNull(STEER_SETTLE_TIMEOUT_MS) { previousJob.join() }
            }
            previousJob?.cancel()
            if (buffer.activeMessage != null || buffer.optimisticUser != null) {
                buffer.finalizeActiveTurn(aborted = false)
                publishNow()
            }
            if (chatState.value.sessionId != sessionId) return@launch
            beginOptimisticTurn(
                userMsg = userMsg.copy(
                    attachments = uploaded.map { ref ->
                        AttachmentViewDto(
                            name = ref.name,
                            uploadKey = ref.uploadKey,
                            mime = ref.mime,
                            isImage = ref.mime.startsWith("image/")
                        )
                    }
                ),
                previewUris = previewUris,
                phase = TurnPhase.SENDING
            )
            followCurrentSession(sessionId, includeHistory = false)
        }
        return true
    }

    private fun beginOptimisticTurn(
        userMsg: ChatMessageViewDto,
        previewUris: List<String?>,
        phase: TurnPhase
    ) {
        buffer.turnPhase = phase
        buffer.optimisticUser = userMsg
        buffer.optimisticPreviewUris = previewUris
        buffer.activeMessage = null
        buffer.activeTurnUsage = null
        buffer.activeTurnCancelled = false
        buffer.queuedSteers = emptyList()
        publishNow()
    }

    private suspend fun launchPromptTurn(
        myGen: Int,
        sessionId: String,
        workspaceUri: String,
        prompt: String,
        clientMessageId: String,
        modelId: String,
        thinkingEffort: ThinkingLevel,
        pending: List<PendingAttachment>,
    ) {
        val uploaded = if (pending.isEmpty()) {
            emptyList()
        } else {
            val activeLimits = limits
            if (activeLimits == null) {
                if (myGen == turnGeneration && chatState.value.sessionId == sessionId) {
                    restoreFailedPendingTurn(pending, apiError(-1, "Attachment limits are not loaded yet."))
                }
                return
            }
            runCatchingSuspend { uploader.upload(workspaceUri, sessionId, pending, activeLimits) }
                .getOrElse { error ->
                    if (myGen == turnGeneration && chatState.value.sessionId == sessionId) {
                        restoreFailedPendingTurn(pending, error)
                    }
                    return
                }
        }

        if (myGen != turnGeneration || chatState.value.sessionId != sessionId) return
        if (uploaded.isNotEmpty()) {
            buffer.optimisticUser = buffer.optimisticUser?.copy(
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
        buffer.turnPhase = TurnPhase.SENDING
        collectChatStream(
            myGen = myGen,
            sessionId = sessionId,
            workspaceUri = workspaceUri,
            prompt = prompt,
            clientMessageId = clientMessageId,
            uploaded = uploaded,
            pending = pending,
            modelId = modelId,
            thinkingEffort = thinkingEffort,
        )
    }

    private fun restoreFailedPendingTurn(pending: List<PendingAttachment>, error: Throwable) {
        buffer.turnPhase = TurnPhase.IDLE
        buffer.optimisticUser = null
        buffer.optimisticPreviewUris = emptyList()
        _attachments.value = pending
        publishNow()
        reportError(error)
    }

    private suspend fun collectChatStream(
        myGen: Int,
        sessionId: String,
        workspaceUri: String,
        prompt: String,
        clientMessageId: String,
        uploaded: List<AttachmentRefDto>,
        pending: List<PendingAttachment>,
        modelId: String,
        thinkingEffort: ThinkingLevel,
    ) {
        var firstFrameMarked = false
        val req = ChatSendRequestDto(
            sessionId = sessionId,
            workspaceUri = workspaceUri,
            text = prompt,
            attachments = uploaded,
            model = modelId,
            thinkingLevel = thinkingEffort,
            clientMessageId = clientMessageId
        )

        val result = runCatchingSuspend {
            core.api.sendChat(req)
            core.api.attachChatViewStream(sessionId, includeHistory = false).collect { ev ->
                if (myGen != turnGeneration || chatState.value.sessionId != sessionId) return@collect
                if (!firstFrameMarked) {
                    firstFrameMarked = true
                    onFirstFrame(sessionId, workspaceUri)
                }
                dispatchUiEvent(sessionId, ev)
            }
        }

        if (myGen != turnGeneration || chatState.value.sessionId != sessionId) return
        if (result.isFailure) {
            val err = result.exceptionOrNull()
            if (buffer.turnPhase == TurnPhase.UPLOADING || buffer.turnPhase == TurnPhase.SENDING) {
                buffer.turnPhase = TurnPhase.IDLE
                buffer.optimisticUser = null
                buffer.optimisticPreviewUris = emptyList()
                _attachments.value = pending
                publishNow()
            } else {
                buffer.finalizeActiveTurn(aborted = false)
                publishNow()
            }
            err?.let(reportError)
        } else if (buffer.activeMessage != null || buffer.turnPhase != TurnPhase.IDLE) {
            buffer.finalizeActiveTurn(aborted = buffer.activeTurnCancelled)
            publishNow()
        }
        sessionsVm.markIdle(sessionId)
        onRefreshBudget()
    }

    fun stop() {
        val id = chatState.value.sessionId
        val cancelGen = turnGeneration
        if (buffer.turnPhase == TurnPhase.UPLOADING || buffer.turnPhase == TurnPhase.SENDING) {
            val wasSending = buffer.turnPhase == TurnPhase.SENDING
            turnGeneration += 1
            buffer.turnPhase = TurnPhase.IDLE
            streamJob?.cancel()
            buffer.optimisticUser = null
            buffer.optimisticPreviewUris = emptyList()
            buffer.activeMessage = null
            buffer.activeTurnUsage = null
            buffer.queuedSteers = emptyList()
            publishNow()
            sessionsVm.markIdle(id)
            if (wasSending) {
                scope.launch { runCatchingSuspend { core.api.abortChat(ChatSessionActionRequestDto(sessionId = id)) } }
            }
            return
        }
        scope.launch {
            runCatchingSuspend { core.api.abortChat(ChatSessionActionRequestDto(sessionId = id)) }.onFailure(reportError)
        }
        scope.launch {
            delay(CANCEL_TIMEOUT_MS)
            if (turnGeneration == cancelGen && chatState.value.sessionId == id && chatState.value.streaming) {
                streamJob?.cancel()
                buffer.activeTurnCancelled = true
                buffer.finalizeActiveTurn(aborted = true)
                publishNow()
                sessionsVm.markIdle(id)
            }
        }
    }

    fun handleSessionUpdated(event: UserEvent.SessionUpdated) {
        val ui = chatState.value
        if (event.session.id == ui.sessionId && streamJob?.isActive != true && !ui.loading) {
            if (event.session.isRunning) {
                followCurrentSession(event.session.id, includeHistory = buffer.committedMessages.isEmpty())
            }
        }
    }

    fun handleSessionDeleted(event: UserEvent.SessionDeleted) {
        if (chatState.value.sessionId == event.sessionId) newChat()
    }

    fun handleResyncRequired() {
        val ui = chatState.value
        if (streamJob?.isActive != true && !ui.loading && (buffer.committedMessages.isNotEmpty() || ui.loadFailed)) {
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

    private fun followCurrentSession(sessionId: String, includeHistory: Boolean = false) {
        stopTracking()
        streamJob = scope.launch {
            var sawTurnDone = false
            val result = runCatchingSuspend {
                core.api.attachChatViewStream(id = sessionId, includeHistory = includeHistory).collect { ev ->
                    if (chatState.value.sessionId != sessionId) return@collect
                    if (ev is UiStreamEvent.TurnDone) sawTurnDone = true
                    dispatchUiEvent(sessionId, ev)
                }
            }
            if (chatState.value.sessionId != sessionId) return@launch
            if (result.isFailure) {
                result.exceptionOrNull()?.let(reportError)
            }
            if (buffer.activeMessage != null || buffer.turnPhase != TurnPhase.IDLE) {
                buffer.finalizeActiveTurn(aborted = buffer.activeTurnCancelled)
                publishNow()
            }
            if (result.isSuccess && !sawTurnDone) {
                val hist = runCatchingSuspend { core.api.sessionHistory(id = sessionId, limit = HISTORY_LIMIT) }.getOrNull()
                if (hist != null && chatState.value.sessionId == sessionId) {
                    buffer.applyHistoryReset(hist)
                    publishNow()
                }
            }
            sessionsVm.markIdle(sessionId)
            onRefreshBudget()
        }
    }

    private fun dispatchUiEvent(sessionId: String, ev: UiStreamEvent) {
        if (chatState.value.sessionId != sessionId) return
        when (buffer.reduce(ev)) {
            PublishUrgency.NOW -> publishNow()
            PublishUrgency.SOON -> publishSoon()
            PublishUrgency.NONE -> Unit
        }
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
        buffer.loadingEarlier = false
        buffer.earlierFailed = false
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
        chatState.update { buffer.buildChatSnapshot(it) }
    }

    companion object {
        fun newSessionId(): String = UUID.randomUUID().toString()
        private const val HISTORY_LIMIT = 200
        private const val PUBLISH_INTERVAL_MS = 16L
        private const val CANCEL_TIMEOUT_MS = 4000L
        private const val STEER_SETTLE_TIMEOUT_MS = 1500L
    }
}
