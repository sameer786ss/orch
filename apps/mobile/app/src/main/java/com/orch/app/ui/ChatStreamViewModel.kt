package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.protocol.ChatMessage
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.MastraFilePayload
import com.orch.app.protocol.MastraSessionState
import com.orch.app.protocol.MessageAttachment
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.apiError
import com.orch.app.protocol.model.AgentMode
import com.orch.app.protocol.model.ClientLimits
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.Project
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.str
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
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID

class ChatStreamViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val preferences: OrchPreferences,
    private val artifactLoader: ArtifactLoader,
    resolver: ContentResolver,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val chatState: MutableStateFlow<ChatUi>,
    private val sessionsVm: SessionsViewModel,
    private val findProjectForWorkspace: (String?, List<Project>) -> Project?,
    private val loadProjects: suspend () -> List<Project>?,
    private val onRefreshBudget: () -> Unit,
    onFileWritten: (String?) -> Unit,
    private val onWorkspaceChanged: (String) -> Unit,
    private val onSessionProjectResolved: (String?) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val reportError: (Throwable) -> Unit
) {
    private val uploader = ChatAttachmentUploader(resolver)
    private val buffer = ChatTurnBuffer(
        onFileWritten = onFileWritten,
        emitNotice = emitNotice,
        onScheduleSessionsRefresh = sessionsVm::scheduleRefreshSessions,
        onModelChanged = ::applyRemoteModelChange,
    )

    private val _modelUi = MutableStateFlow(ModelUi())
    val modelUi: StateFlow<ModelUi> = _modelUi.asStateFlow()

    val chat: StateFlow<ChatUi> = chatState.asStateFlow()

    private val _attachments = MutableStateFlow<List<PendingAttachment>>(emptyList())
    val attachments: StateFlow<List<PendingAttachment>> = _attachments.asStateFlow()

    private var limits: ClientLimits? = null
    private var pagingGeneration = 0
    private var turnGeneration = 0
    private val createdSessions = HashSet<String>()

    private var streamJob: Job? = null
    private var historyJob: Job? = null
    private var publishJob: Job? = null

    fun setLimits(next: ClientLimits) {
        limits = next
    }

    fun applyModels(list: List<ModelOption>, savedModelId: String?, savedEffort: ThinkingLevel?) {
        if (list.isEmpty()) return
        val preferredId = _modelUi.value.selectedModelId.takeIf { it.isNotBlank() } ?: savedModelId
        val selected = list.firstOrNull { it.id == preferredId } ?: list.first()
        val effort = resolveThinkingEffort(selected, savedEffort ?: _modelUi.value.thinkingEffort)
        _modelUi.value = ModelUi(models = list, selectedModelId = selected.id, thinkingEffort = effort)
    }

    fun selectModel(id: String) {
        val current = _modelUi.value
        val model = current.models.firstOrNull { it.id == id } ?: return
        val nextEffort = resolveThinkingEffort(model, current.thinkingEffort)
        _modelUi.value = current.copy(selectedModelId = model.id, thinkingEffort = nextEffort)
        val activeSessionId = chatState.value.sessionId
        val userId = core.currentUserId()
        scope.launch {
            preferences.setModelId(model.id)
            preferences.setThinkingEffort(nextEffort)
            if (userId != null && "$userId:$activeSessionId" in createdSessions) {
                runCatchingSuspend {
                    core.api.switchModel(userId, activeSessionId, model.id, nextEffort)
                }
            }
        }
    }

    private fun applyRemoteModelChange(modelId: String?, thinkingLevel: String?) {
        _modelUi.update { cur ->
            if (cur.models.isEmpty()) return@update cur
            val nextModel = modelId?.let { id -> cur.models.firstOrNull { it.id == id } }
                ?: cur.models.firstOrNull { it.id == cur.selectedModelId }
                ?: return@update cur
            val parsedEffort = thinkingLevel?.let { raw ->
                ThinkingLevel.entries.firstOrNull { it.value == raw }
            }
            val nextEffort = resolveThinkingEffort(nextModel, parsedEffort ?: cur.thinkingEffort)
            if (nextModel.id == cur.selectedModelId && nextEffort == cur.thinkingEffort) {
                cur
            } else {
                cur.copy(selectedModelId = nextModel.id, thinkingEffort = nextEffort)
            }
        }
    }

    private fun applySessionStateSnapshot(sessionState: MastraSessionState?) {
        if (sessionState == null) return
        sessionState.modeId?.let { buffer.modeId = it }
        sessionState.tasks.let { buffer.tasks = it }
        applyRemoteModelChange(
            modelId = sessionState.modelId,
            thinkingLevel = sessionState.settings?.thinkingLevel ?: sessionState.thinkingLevel,
        )
        val hydratedOm = sessionState.omProgress?.meaningfulOrNull()
        if (hydratedOm != null) {
            buffer.omProgress = hydratedOm
        }
        val hydratedUsage = sessionState.contextUsage?.let(SessionTokenUsage::from)
        if (hydratedUsage != null && (hydratedUsage.contextTokens > 0L || hydratedUsage.inputTokens > 0L || hydratedUsage.outputTokens > 0L)) {
            buffer.sessionUsage = hydratedUsage
        } else if (hydratedOm != null && hydratedOm.totalTokens > 0L && buffer.sessionUsage.contextTokens <= 0L) {
            buffer.sessionUsage = SessionTokenUsage(contextTokens = hydratedOm.totalTokens)
        }
    }

    fun selectThinkingEffort(effort: ThinkingLevel) {
        val current = _modelUi.value
        val model = current.models.firstOrNull { it.id == current.selectedModelId } ?: return
        val resolved = resolveThinkingEffort(model, effort)
        _modelUi.value = current.copy(thinkingEffort = resolved)
        val activeSessionId = chatState.value.sessionId
        val userId = core.currentUserId()
        scope.launch {
            preferences.setThinkingEffort(resolved)
            if (userId != null && "$userId:$activeSessionId" in createdSessions) {
                runCatchingSuspend {
                    core.api.switchModel(userId, activeSessionId, model.id, resolved)
                }
            }
        }
    }

    fun onActiveProjectChanged(project: Project?) {
        if (!chatState.value.projectLocked) {
            chatState.update { it.copy(project = project) }
        }
    }

    fun onProjectDeleted(deletedProjectId: String, nextProject: Project?) {
        val current = chatState.value
        if (current.project?.id == deletedProjectId) {
            if (current.projectLocked) {
                newChat(nextProject?.id)
            } else {
                chatState.update { it.copy(project = nextProject) }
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
    }

    fun openSession(id: String, force: Boolean = false) {
        val sameSession = id == chatState.value.sessionId
        if (!force && sameSession && chatState.value.rows.isNotEmpty()) return
        val userId = core.currentUserId() ?: return
        stopTracking()
        buffer.reset()
        resetPaging()
        if (!sameSession) _attachments.value = emptyList()
        val thread = workspaceState.value.sessions.firstOrNull { it.id == id }
        val initialProject = findProjectForWorkspace(thread?.workspaceUri, workspaceState.value.projects)
            ?: chatState.value.project.takeIf { sameSession }
        onSessionProjectResolved(initialProject?.id)
        val nextChat = ChatUi(
            sessionId = id,
            loading = true,
            project = initialProject,
        )
        onWorkspaceChanged(nextChat.workspaceUri)
        chatState.value = nextChat
        historyJob = scope.launch {
            val msgsDeferred = async {
                runCatchingSuspend { core.api.listThreadMessages(userId, id, page = 0, perPage = HISTORY_LIMIT) }
            }
            val listDeferred = async { sessionsVm.loadSessions() }
            val projectsDeferred = async {
                val ws = workspaceState.value
                if (ws.projects.isEmpty() || ws.projectsFailed) loadProjects() else ws.projects
            }
            val page = msgsDeferred.await().getOrElse {
                reportError(it)
                chatState.update { state -> state.copy(loading = false, loadFailed = true) }
                return@launch
            }
            val freshThread = listDeferred.await()?.firstOrNull { it.id == id } ?: thread
            val projectList = projectsDeferred.await() ?: workspaceState.value.projects
            val matchedProject = findProjectForWorkspace(freshThread?.workspaceUri, projectList)
                ?: chatState.value.project
            onSessionProjectResolved(matchedProject?.id)
            val workspaceUri = matchedProject?.workspaceUri ?: OrchConstants.CLOUD_SCRATCH_WORKSPACE
            onWorkspaceChanged(workspaceUri)
            val isRunning = freshThread?.isActive == true
            val sessionState = if (isRunning || page.messages.isNotEmpty()) {
                runCatchingSuspend {
                    ensureSessionCreated(userId, id, workspaceUri)
                    core.api.sessionState(userId, id)
                }.getOrNull()
            } else {
                null
            }
            if (chatState.value.sessionId != id) return@launch
            val effectiveRunning = isRunning || (sessionState?.running == true)
            val restoredApprovals = sessionState?.pendingApprovals.orEmpty()
            val restoredSuspensions = sessionState?.pendingSuspensions.orEmpty()
            chatState.update { state -> state.copy(project = matchedProject, loading = false, loadFailed = false) }
            buffer.applyHistoryReset(page, effectiveRunning)
            applySessionStateSnapshot(sessionState)
            buffer.pendingApprovals = restoredApprovals
            buffer.pendingSuspensions = restoredSuspensions
            publishNow()
            if (effectiveRunning || restoredApprovals.isNotEmpty() || restoredSuspensions.isNotEmpty()) {
                followCurrentSession(userId, id, workspaceUri)
            }
        }
    }

    fun loadEarlier() {
        val current = chatState.value
        val userId = core.currentUserId() ?: return
        if (!buffer.hasMore || buffer.loadingEarlier) return
        val id = current.sessionId
        val page = buffer.nextPage
        val generation = pagingGeneration
        buffer.loadingEarlier = true
        buffer.earlierFailed = false
        publishNow()
        scope.launch {
            val result = runCatchingSuspend {
                core.api.listThreadMessages(userId, id, page = page, perPage = HISTORY_LIMIT)
            }
            if (chatState.value.sessionId != id || pagingGeneration != generation) return@launch
            buffer.loadingEarlier = false
            result.onSuccess { res ->
                buffer.prependHistory(res)
            }.onFailure {
                buffer.earlierFailed = true
                reportError(it)
            }
            publishNow()
        }
    }

    fun deleteSession(id: String) {
        val userId = core.currentUserId() ?: return
        if (!sessionsVm.markDeleting(id)) return
        val deletingCurrent = chatState.value.sessionId == id
        val currentProjectId = chatState.value.project?.id
        sessionsVm.removeDeleted(id)
        if (deletingCurrent) newChat(currentProjectId)

        scope.launch {
            val result = runCatchingSuspend {
                ensureSessionCreated(userId, id, OrchConstants.CLOUD_SCRATCH_WORKSPACE)
                core.api.deleteThread(userId, id)
                createdSessions.remove("$userId:$id")
            }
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

    private suspend fun ensureSessionCreated(userId: String, sessionId: String, workspaceUri: String) {
        val key = "$userId:$sessionId"
        if (key !in createdSessions) {
            core.api.createControllerSession(userId, sessionId, workspaceUri)
            createdSessions.add(key)
        }
    }

    fun send(text: String): Boolean {
        val ui = chatState.value
        val userId = core.currentUserId() ?: return false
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
        val clientMessageId = "opt-${UUID.randomUUID()}"
        val optimisticAttachments = pending.map { item ->
            MessageAttachment(name = item.name, isImage = item.isImage)
        }
        val userMsg = ChatMessage(
            id = clientMessageId,
            isUser = true,
            tsMillis = System.currentTimeMillis(),
            text = prompt.ifEmpty { null },
            attachments = optimisticAttachments
        )
        val previewUris = pending.map { it.uri.toString() }
        val wasStreaming = ui.streaming || streamJob?.isActive == true

        _attachments.value = emptyList()
        if (wasStreaming) {
            val followUpText = prompt.ifEmpty { "Continue" }
            val queueId = UUID.randomUUID().toString()
            buffer.queuedFollowUps = buffer.queuedFollowUps + QueuedFollowUp(
                id = queueId,
                text = followUpText,
                sending = true,
            )
            publishNow()
            scope.launch {
                val activeLimits = limits
                if (pending.isNotEmpty() && activeLimits == null) {
                    buffer.queuedFollowUps = buffer.queuedFollowUps.filterNot { it.id == queueId }
                    _attachments.value = pending
                    publishNow()
                    reportError(apiError(-1, "Attachment limits are not loaded yet."))
                    return@launch
                }
                runCatchingSuspend {
                    val files = if (pending.isEmpty()) emptyList() else uploader.encodeAll(pending, activeLimits!!)
                    ensureSessionCreated(userId, sessionId, workspaceUri)
                    core.api.sendOrFollowUpMessage(userId, sessionId, followUpText, files, workspaceUri, followUp = true)
                }.onSuccess {
                    if (chatState.value.sessionId == sessionId) {
                        buffer.queuedFollowUps = buffer.queuedFollowUps.map { item ->
                            if (item.id == queueId && item.sending) item.copy(sending = false) else item
                        }
                        publishNow()
                    }
                }.onFailure { err ->
                    if (chatState.value.sessionId == sessionId) {
                        buffer.queuedFollowUps = buffer.queuedFollowUps.filterNot { it.id == queueId }
                        _attachments.value = pending
                        publishNow()
                    }
                    reportError(err)
                }
            }
            return true
        }

        val myGen = ++turnGeneration
        stopTracking()
        buffer.turnPhase = TurnPhase.SENDING
        buffer.optimisticUser = userMsg
        buffer.optimisticPreviewUris = previewUris
        buffer.activeMessage = null
        buffer.activeTurnCancelled = false
        buffer.queuedFollowUps = emptyList()
        publishNow()

        ui.project?.id?.let { projectId -> scope.launch { runCatchingSuspend { core.api.warmProject(projectId) } } }

        streamJob = scope.launch {
            launchTurn(
                myGen = myGen,
                userId = userId,
                sessionId = sessionId,
                workspaceUri = workspaceUri,
                prompt = prompt,
                pending = pending,
                modelId = model.id,
                thinkingEffort = modelState.thinkingEffort,
                modeId = ui.modeId,
            )
        }
        return true
    }

    private suspend fun launchTurn(
        myGen: Int,
        userId: String,
        sessionId: String,
        workspaceUri: String,
        prompt: String,
        pending: List<PendingAttachment>,
        modelId: String,
        thinkingEffort: ThinkingLevel,
        modeId: AgentMode,
    ) {
        val activeLimits = limits
        if (pending.isNotEmpty() && activeLimits == null) {
            restoreFailedPendingTurn(pending, apiError(-1, "Attachment limits are not loaded yet."))
            return
        }

        val files: List<MastraFilePayload> = try {
            if (pending.isEmpty()) emptyList() else uploader.encodeAll(pending, activeLimits!!)
        } catch (err: Throwable) {
            if (myGen == turnGeneration && chatState.value.sessionId == sessionId) {
                restoreFailedPendingTurn(pending, err)
            }
            return
        }

        if (myGen != turnGeneration || chatState.value.sessionId != sessionId) return

        val readyResult = runCatchingSuspend {
            ensureSessionCreated(userId, sessionId, workspaceUri)
            core.api.setSessionState(userId, sessionId, buildJsonObject {
                put("workspaceUri", workspaceUri)
                put("thinkingLevel", thinkingEffort.value)
            })
            if (modeId != AgentMode.BUILD) {
                core.api.switchMode(userId, sessionId, modeId)
            }
            core.api.switchModel(userId, sessionId, modelId, thinkingEffort)
        }
        if (readyResult.isFailure) {
            if (myGen == turnGeneration && chatState.value.sessionId == sessionId) {
                restoreFailedPendingTurn(pending, readyResult.exceptionOrNull()!!)
            }
            return
        }

        val sseJob = scope.launch {
            runCatchingSuspend {
                var firstFrame = false
                core.api.streamSessionEvents(userId, sessionId).collect { ev ->
                    if (myGen != turnGeneration || chatState.value.sessionId != sessionId) return@collect
                    if (!firstFrame) {
                        firstFrame = true
                        sessionsVm.ensureLiveSession(sessionId, workspaceUri, System.currentTimeMillis())
                    }
                    dispatchControllerEvent(sessionId, ev)
                }
            }.onFailure { err ->
                if (myGen == turnGeneration && chatState.value.sessionId == sessionId) {
                    reportError(err)
                }
            }
        }

        val sendResult = runCatchingSuspend {
            core.api.sendOrFollowUpMessage(userId, sessionId, prompt, files, workspaceUri, followUp = false)
        }
        if (sendResult.isFailure) {
            sseJob.cancel()
            if (myGen == turnGeneration && chatState.value.sessionId == sessionId) {
                restoreFailedPendingTurn(pending, sendResult.exceptionOrNull()!!)
            }
            return
        }

        sseJob.join()
        if (myGen != turnGeneration || chatState.value.sessionId != sessionId) return
        if (buffer.activeMessage != null || buffer.turnPhase != TurnPhase.IDLE) {
            buffer.finalizeActiveTurn(
                aborted = buffer.activeTurnCancelled,
                keepSuspensions = buffer.pendingSuspensions.isNotEmpty(),
            )
            publishNow()
        }
        sessionsVm.markIdle(sessionId)
        onRefreshBudget()
    }

    private fun restoreFailedPendingTurn(pending: List<PendingAttachment>, error: Throwable) {
        buffer.turnPhase = TurnPhase.IDLE
        buffer.optimisticUser = null
        buffer.optimisticPreviewUris = emptyList()
        _attachments.value = pending
        publishNow()
        reportError(error)
    }

    fun stop() {
        val userId = core.currentUserId() ?: return
        val id = chatState.value.sessionId
        val cancelGen = turnGeneration
        scope.launch {
            runCatchingSuspend { core.api.abortRun(userId, id) }.onFailure(reportError)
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

    fun switchMode(modeId: AgentMode) {
        val userId = core.currentUserId() ?: return
        val id = chatState.value.sessionId
        buffer.modeId = modeId
        publishNow()
        if ("$userId:$id" !in createdSessions) return
        scope.launch {
            runCatchingSuspend { core.api.switchMode(userId, id, modeId) }.onFailure(reportError)
        }
    }

    fun approveTool(toolCallId: String, approved: Boolean, alwaysAllowCategory: Boolean = false) {
        val userId = core.currentUserId() ?: return
        val current = chatState.value
        val id = current.sessionId
        val workspaceUri = current.workspaceUri
        buffer.pendingApprovals = buffer.pendingApprovals.filterNot { it.toolCallId == toolCallId }
        publishNow()
        if (streamJob?.isActive != true) {
            followCurrentSession(userId, id, workspaceUri)
        }
        scope.launch {
            runCatchingSuspend {
                ensureSessionCreated(userId, id, workspaceUri)
                core.api.approveToolCall(userId, id, toolCallId, approved, alwaysAllowCategory)
            }.onFailure(reportError)
        }
    }

    fun respondToolSuspension(toolCallId: String, resumeData: JsonElement) {
        val userId = core.currentUserId() ?: return
        val current = chatState.value
        val id = current.sessionId
        val workspaceUri = current.workspaceUri
        buffer.pendingSuspensions = buffer.pendingSuspensions.filterNot { it.toolCallId == toolCallId }
        buffer.turnPhase = TurnPhase.STREAMING
        publishNow()
        if (streamJob?.isActive != true) {
            followCurrentSession(userId, id, workspaceUri)
        }
        scope.launch {
            runCatchingSuspend {
                ensureSessionCreated(userId, id, workspaceUri)
                core.api.respondToolSuspension(userId, id, toolCallId, resumeData)
            }.onFailure(reportError)
        }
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

    private fun followCurrentSession(userId: String, sessionId: String, workspaceUri: String) {
        stopTracking()
        streamJob = scope.launch {
            runCatchingSuspend {
                ensureSessionCreated(userId, sessionId, workspaceUri)
                core.api.streamSessionEvents(userId, sessionId).collect { ev ->
                    if (chatState.value.sessionId != sessionId) return@collect
                    dispatchControllerEvent(sessionId, ev)
                    if (ev.str("type") == "agent_end") return@collect
                }
            }.onFailure { err ->
                if (chatState.value.sessionId == sessionId) reportError(err)
            }
            if (chatState.value.sessionId != sessionId) return@launch
            if (buffer.activeMessage != null || buffer.turnPhase != TurnPhase.IDLE) {
                buffer.finalizeActiveTurn(
                    aborted = buffer.activeTurnCancelled,
                    keepSuspensions = buffer.pendingSuspensions.isNotEmpty(),
                )
                publishNow()
            }
            sessionsVm.markIdle(sessionId)
            onRefreshBudget()
        }
    }

    private fun dispatchControllerEvent(sessionId: String, ev: JsonObject) {
        if (chatState.value.sessionId != sessionId) return
        when (buffer.reduceControllerEvent(ev)) {
            PublishUrgency.NOW -> publishNow()
            PublishUrgency.SOON -> publishSoon()
            PublishUrgency.NONE -> Unit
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
        private const val HISTORY_LIMIT = 80
        private const val PUBLISH_INTERVAL_MS = 16L
        private const val CANCEL_TIMEOUT_MS = 4000L
    }
}
