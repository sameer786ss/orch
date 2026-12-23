package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.TimelineBlock
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.WorkedItem
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.protocol.model.ClientLimits
import com.orch.app.protocol.model.CreateThreadRequest
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.RespondInteractionRequest
import com.orch.app.protocol.model.RunInfo
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.SendPromptRequest
import com.orch.app.protocol.model.SteerRunRequest
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.UpdateThreadRequest
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class ChatStreamController(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val preferences: OrchPreferences,
    resolver: ContentResolver,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val chatState: MutableStateFlow<ChatUi>,
    private val sessionsController: SessionsController,
    private val onWorkspaceResolved: (workspaceUri: String, workspaceLabel: String) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val reportError: (Throwable) -> Unit
) {
    private val uploader = ChatAttachmentUploader(resolver)
    private val _modelUi = MutableStateFlow(ModelUi())
    val modelUi: StateFlow<ModelUi> = _modelUi.asStateFlow()

    val chat: StateFlow<ChatUi> = chatState.asStateFlow()

    private val _attachments = MutableStateFlow<List<PendingAttachment>>(emptyList())
    val attachments: StateFlow<List<PendingAttachment>> = _attachments.asStateFlow()

    private val _submittingInteractions = MutableStateFlow<Set<String>>(emptySet())
    val submittingInteractions: StateFlow<Set<String>> = _submittingInteractions.asStateFlow()

    private var limits: ClientLimits? = null
    private var loadJob: Job? = null
    private var threadConfigJob: Job? = null
    private var loadingThreadId: String? = null
    private var userChangedModel = false
    private var userChangedEffort = false
    private var defaultModelId: String? = null
    private var defaultThinkingEffort: ThinkingLevel? = null
    private val pendingLoadEvents = mutableListOf<UserEvent>()

    private fun activeLimits(): ClientLimits = limits ?: ClientLimits(
        maxAttachmentTotalBytes = OrchConstants.MAX_ATTACHMENT_TOTAL_BYTES,
        maxAttachmentFileBytes = OrchConstants.MAX_ATTACHMENT_SOURCE_BYTES,
        imageExtensions = OrchConstants.RASTER_EXTENSIONS.toList(),
    )

    fun setLimits(next: ClientLimits) {
        limits = next
    }

    fun applyModels(list: List<ModelOption>, savedModelId: String?, savedEffort: ThinkingLevel?) {
        if (list.isEmpty()) return
        val current = _modelUi.value
        val preferredId = if (userChangedModel) current.selectedModelId else (savedModelId ?: current.selectedModelId)
        val selected = list.firstOrNull { it.id == preferredId } ?: list.first()
        val preferredEffort = if (userChangedEffort) current.thinkingEffort else (savedEffort ?: current.thinkingEffort)
        val effort = resolveThinkingEffort(selected, preferredEffort)
        if (!userChangedModel) defaultModelId = selected.id
        if (!userChangedEffort) defaultThinkingEffort = effort
        _modelUi.value = ModelUi(models = list, selectedModelId = selected.id, thinkingEffort = effort)
    }

    private fun resolveContextWindow(modelId: String?): Long =
        _modelUi.value.models.firstOrNull { it.id == modelId }?.contextWindow
            ?: OrchConstants.MODEL_CATALOG.firstOrNull { it.id == modelId }?.contextWindow
            ?: 0L

    private fun persistModelConfig(
        threadId: String?,
        prevModelId: String,
        prevEffort: ThinkingLevel,
    ) {
        val snap = _modelUi.value
        val modelId = snap.selectedModelId.takeIf { it.isNotBlank() } ?: return
        val effort = snap.thinkingEffort
        val uid = core.currentUserId().orEmpty()
        threadConfigJob?.cancel()
        threadConfigJob = scope.launch {
            preferences.setModelId(uid, modelId)
            preferences.setThinkingEffort(uid, effort)
            if (threadId != null) {
                runCatchingSuspend {
                    core.api.updateThread(threadId, UpdateThreadRequest(modelId = modelId, thinkingLevel = effort))
                }.onFailure { err ->
                    _modelUi.update { cur ->
                        if (chatState.value.threadId == threadId && cur.selectedModelId == modelId && cur.thinkingEffort == effort) {
                            cur.copy(selectedModelId = prevModelId, thinkingEffort = prevEffort)
                        } else {
                            cur
                        }
                    }
                    reportError(err)
                }
            }
        }
    }

    fun selectModel(id: String) {
        val current = _modelUi.value
        val model = current.models.firstOrNull { it.id == id } ?: return
        val nextEffort = resolveThinkingEffort(model, current.thinkingEffort)
        userChangedModel = true
        defaultModelId = model.id
        defaultThinkingEffort = nextEffort
        _modelUi.value = current.copy(selectedModelId = model.id, thinkingEffort = nextEffort)
        persistModelConfig(chatState.value.threadId, current.selectedModelId, current.thinkingEffort)
    }

    fun selectThinkingEffort(effort: ThinkingLevel) {
        val current = _modelUi.value
        val model = current.models.firstOrNull { it.id == current.selectedModelId } ?: return
        val resolved = resolveThinkingEffort(model, effort)
        userChangedEffort = true
        defaultThinkingEffort = resolved
        _modelUi.value = current.copy(thinkingEffort = resolved)
        persistModelConfig(chatState.value.threadId, current.selectedModelId, current.thinkingEffort)
    }

    fun onWorkspaceSelected(workspaceUri: String, workspaceLabel: String) {
        if (chatState.value.threadId != null) return
        chatState.update {
            it.copy(
                workspaceUri = workspaceUri.ifBlank { OrchConstants.CLOUD_DEFAULT_WORKSPACE },
                workspaceLabel = workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL },
            )
        }
    }

    fun newChat(
        workspaceUri: String = workspaceState.value.activeWorkspaceUri,
        workspaceLabel: String = workspaceState.value.activeWorkspaceLabel,
    ) {
        loadJob?.cancel()
        loadingThreadId = null
        pendingLoadEvents.clear()
        val uri = workspaceUri.ifBlank { OrchConstants.CLOUD_DEFAULT_WORKSPACE }
        val label = workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }
        chatState.value = ChatUi(
            workspaceUri = uri,
            workspaceLabel = label,
        )
        _attachments.value = emptyList()
        _modelUi.update { cur ->
            if (cur.models.isEmpty()) return@update cur
            val selected = defaultModelId?.let { id -> cur.models.firstOrNull { it.id == id } }
                ?: cur.models.first()
            val effort = resolveThinkingEffort(selected, defaultThinkingEffort ?: cur.thinkingEffort)
            cur.copy(selectedModelId = selected.id, thinkingEffort = effort)
        }
    }

    fun openThread(id: String, force: Boolean = false) {
        val cleanId = id.trim()
        if (cleanId.isEmpty()) return
        val previous = chatState.value
        if (!force && previous.threadId == cleanId && !previous.loading && !previous.loadFailed) return
        loadJob?.cancel()
        if (previous.threadId != cleanId) {
            _attachments.value = emptyList()
        }
        val cached = workspaceState.value.sessions.firstOrNull { it.id == cleanId }
        val fallbackUri = cached?.workspaceUri ?: workspaceState.value.activeWorkspaceUri
        val fallbackLabel = cached?.workspaceLabel ?: workspaceState.value.activeWorkspaceLabel
        loadingThreadId = cleanId
        pendingLoadEvents.clear()
        chatState.value = if (previous.threadId == cleanId) {
            ChatUi(
                conversationKey = previous.conversationKey,
                threadId = cleanId,
                thread = cached,
                workspaceUri = fallbackUri,
                workspaceLabel = fallbackLabel,
                loading = true,
            )
        } else {
            ChatUi(
                threadId = cleanId,
                thread = cached,
                workspaceUri = fallbackUri,
                workspaceLabel = fallbackLabel,
                loading = true,
            )
        }

        loadJob = scope.launch {
            runCatchingSuspend { core.api.getThread(cleanId) }
                .onSuccess { snap ->
                    if (chatState.value.threadId != cleanId) return@onSuccess
                    sessionsController.upsertThread(snap.thread)
                    onWorkspaceResolved(snap.thread.workspaceUri, snap.thread.workspaceLabel)
                    applyRemoteModelChange(snap.thread.modelId, snap.thread.thinkingLevel)
                    val buffered = pendingLoadEvents.toList()
                    loadingThreadId = null
                    pendingLoadEvents.clear()
                    val activeRun = snap.activeRun?.let {
                        RunInfo(
                            id = it.id,
                            threadId = it.threadId,
                            status = it.status,
                            startedAt = it.startedAt,
                            finishedAt = it.finishedAt,
                            errorMessage = it.errorMessage,
                        )
                    }
                    chatState.update {
                        if (it.threadId != cleanId) return@update it
                        it.copy(
                            thread = snap.thread,
                            activeRun = activeRun,
                            taskStatus = snap.thread.taskStatus,
                            blocks = snap.blocks.sortedBy { b -> b.seq },
                            pendingInteractions = snap.pendingInteractions,
                            appliedSeq = snap.snapshotSeq,
                            promptTokens = snap.thread.lastPromptTokens,
                            contextWindow = resolveContextWindow(snap.thread.modelId),
                            workspaceUri = snap.thread.workspaceUri,
                            workspaceLabel = snap.thread.workspaceLabel,
                            compacting = snap.blocks.any { b -> b is TimelineBlock.Compaction && b.status == "running" },
                            loading = false,
                            loadFailed = false,
                            errorMessage = if (activeRun?.status == RunStatus.FAILED) activeRun.errorMessage ?: "Run failed" else null,
                        )
                    }
                    for (ev in buffered) {
                        applyUserEvent(ev)
                    }
                }
                .onFailure { err ->
                    if (chatState.value.threadId == cleanId) {
                        loadingThreadId = null
                        pendingLoadEvents.clear()
                    }
                    OrchSentry.captureError(err, area = "chat", action = "open_thread")
                    chatState.update {
                        if (it.threadId != cleanId) return@update it
                        it.copy(
                            loading = false,
                            loadFailed = true,
                            errorMessage = err.toApiError().message,
                        )
                    }
                }
        }
    }

    fun handleResyncRequired() {
        val currentId = chatState.value.threadId ?: return
        openThread(currentId, force = true)
    }

    suspend fun send(text: String): Boolean {
        val trimmed = text.trim()
        val pendingFiles = _attachments.value
        val current = chatState.value
        if (current.sending || current.loading || current.loadFailed) return false
        if (trimmed.isEmpty() && pendingFiles.isEmpty()) return false

        val expectedThreadId = current.threadId
        val startConversationKey = current.conversationKey
        var targetThreadId = expectedThreadId
        chatState.update { it.copy(sending = true, errorMessage = null) }
        _attachments.value = emptyList()

        return scope.async {
            runCatchingSuspend {
                val attachmentsDto = uploader.encodeAll(pendingFiles, activeLimits())
                val afterEncode = chatState.value
                if (afterEncode.conversationKey != startConversationKey || afterEncode.threadId != expectedThreadId) {
                    return@runCatchingSuspend false
                }
                val modelId = _modelUi.value.selectedModelId.takeIf { it.isNotBlank() }
                val thinking = _modelUi.value.thinkingEffort

                val threadId: String = if (expectedThreadId != null) {
                    expectedThreadId
                } else {
                    val created = core.api.createThread(
                        CreateThreadRequest(
                            workspaceUri = afterEncode.workspaceUri,
                            workspaceLabel = afterEncode.workspaceLabel,
                            modelId = modelId,
                            thinkingLevel = thinking,
                        )
                    )
                    sessionsController.upsertThread(created)
                    if (chatState.value.conversationKey != startConversationKey || chatState.value.threadId != null) {
                        return@runCatchingSuspend false
                    }
                    targetThreadId = created.id
                    chatState.update {
                        it.copy(
                            threadId = created.id,
                            thread = created,
                            contextWindow = resolveContextWindow(created.modelId),
                            errorMessage = null,
                        )
                    }
                    created.id
                }
                if (chatState.value.streaming) {
                    core.api.steerRun(
                        threadId = threadId,
                        req = SteerRunRequest(text = trimmed.ifEmpty { "See attached files." }, attachments = attachmentsDto),
                    )
                } else {
                    val started = core.api.startRun(
                        threadId = threadId,
                        req = SendPromptRequest(
                            text = trimmed,
                            attachments = attachmentsDto,
                            modelId = modelId,
                            thinkingLevel = thinking,
                        )
                    )
                    chatState.update { state ->
                        if (state.threadId != threadId) return@update state
                        val nextRun = when {
                            state.activeRun == null -> started.run
                            state.activeRun.id == started.run.id &&
                                (state.activeRun.status == RunStatus.RUNNING || state.activeRun.status == RunStatus.WAITING_INTERACTION) -> started.run
                            else -> state.activeRun
                        }
                        state.copy(
                            activeRun = nextRun,
                            blocks = upsertBlock(state.blocks, started.userBlock),
                            errorMessage = null,
                        )
                    }
                }
                true
            }.fold(
                onSuccess = { accepted ->
                    val stillOnSameThread = chatState.value.conversationKey == startConversationKey &&
                        (chatState.value.threadId == targetThreadId || (expectedThreadId == null && chatState.value.threadId == null))
                    if (stillOnSameThread) {
                        chatState.update { it.copy(sending = false) }
                        if (!accepted) restoreAttachments(pendingFiles)
                    }
                    accepted
                },
                onFailure = { err ->
                    OrchSentry.captureError(err, area = "chat", action = "send")
                    val stillOnSameThread = chatState.value.conversationKey == startConversationKey &&
                        (chatState.value.threadId == targetThreadId || (expectedThreadId == null && chatState.value.threadId == null))
                    if (stillOnSameThread) {
                        restoreAttachments(pendingFiles)
                        chatState.update { it.copy(sending = false, errorMessage = err.toApiError().message) }
                    }
                    false
                }
            )
        }.await()
    }

    private fun restoreAttachments(pendingFiles: List<PendingAttachment>) {
        if (pendingFiles.isEmpty()) return
        _attachments.update { cur ->
            val uris = cur.mapTo(HashSet()) { it.uri }
            pendingFiles.filterNot { it.uri in uris } + cur
        }
    }

    fun stop() {
        val current = chatState.value
        if (!current.streaming) return
        val runId = current.activeRun?.id ?: return
        scope.launch {
            runCatchingSuspend { core.api.cancelRun(runId) }
                .onFailure { reportError(it) }
        }
    }

    fun respondApproval(interactionId: String, decision: ApprovalDecision) =
        sendInteractionResponse(interactionId, RespondInteractionRequest(decision = decision))

    fun respondQuestion(interactionId: String, answer: String) {
        val trimmed = answer.trim()
        if (trimmed.isEmpty()) return
        sendInteractionResponse(interactionId, RespondInteractionRequest(answer = trimmed))
    }

    private fun sendInteractionResponse(interactionId: String, body: RespondInteractionRequest) {
        val threadId = chatState.value.threadId
        if (interactionId in _submittingInteractions.value) return
        _submittingInteractions.update { it + interactionId }
        scope.launch {
            runCatchingSuspend {
                core.api.respondInteraction(interactionId, body)
            }.onSuccess {
                chatState.update { state ->
                    if (state.threadId != threadId) state else resolveInteraction(state, interactionId)
                }
            }.onFailure { err ->
                reportError(err)
            }
            _submittingInteractions.update { it - interactionId }
        }
    }

    private fun resolveInteraction(state: ChatUi, interactionId: String, seq: Long? = null): ChatUi {
        val next = state.pendingInteractions.filterNot { it.id == interactionId }
        val nextRun = if (next.isEmpty() && state.activeRun?.status == RunStatus.WAITING_INTERACTION) {
            state.activeRun.copy(status = RunStatus.RUNNING)
        } else {
            state.activeRun
        }
        return if (seq != null) {
            state.copy(pendingInteractions = next, activeRun = nextRun, appliedSeq = seq)
        } else {
            state.copy(pendingInteractions = next, activeRun = nextRun)
        }
    }

    fun deleteThread(threadId: String) {
        if (!sessionsController.markDeleting(threadId)) return
        scope.launch {
            runCatchingSuspend { core.api.deleteThread(threadId) }
                .onSuccess {
                    sessionsController.removeDeleted(threadId)
                    if (chatState.value.threadId == threadId) {
                        newChat()
                    }
                }
                .onFailure { err ->
                    sessionsController.unmarkDeleting(threadId)
                    reportError(err)
                }
        }
    }

    fun addAttachments(uris: List<Uri>) {
        if (uris.isEmpty()) return
        val activeLimits = activeLimits()
        val existing = _attachments.value.mapTo(HashSet()) { it.uri }
        scope.launch {
            val described = withContext(Dispatchers.IO) {
                uris.mapNotNull { uri ->
                    if (uri in existing) null else uploader.describe(uri, activeLimits)
                }
            }
            val modelSupportsVision = _modelUi.value.models
                .firstOrNull { it.id == _modelUi.value.selectedModelId }?.vision
                ?: OrchConstants.MODEL_CATALOG
                    .firstOrNull { it.id == _modelUi.value.selectedModelId }?.vision
                ?: false
            var runningBytes = _attachments.value.sumOf { it.size }
            val added = ArrayList<PendingAttachment>()
            for (desc in described) {
                if (desc.size > activeLimits.maxAttachmentFileBytes) {
                    emitNotice("${desc.name} exceeds the file size limit.")
                    continue
                }
                if (runningBytes + desc.size > activeLimits.maxAttachmentTotalBytes) {
                    emitNotice("Total attachments exceed the size limit.")
                    break
                }
                if (desc.isImage && !modelSupportsVision) {
                    emitNotice("Selected model does not support image attachments.")
                    continue
                }
                runningBytes += desc.size
                added += desc
            }
            if (added.isNotEmpty()) {
                _attachments.update { current ->
                    val currentUris = current.mapTo(HashSet()) { it.uri }
                    current + added.filterNot { it.uri in currentUris }
                }
            }
        }
    }

    fun removeAttachment(uri: Uri) {
        _attachments.update { list -> list.filterNot { it.uri == uri } }
    }

    fun applyUserEvent(ev: UserEvent) {
        val loadingId = loadingThreadId
        if (loadingId != null) {
            val targetId = when (ev) {
                is UserEvent.ThreadUpdated -> ev.thread.id
                is UserEvent.RunStarted -> ev.threadId
                is UserEvent.RunFinished -> ev.threadId
                is UserEvent.BlockStarted -> ev.threadId
                is UserEvent.BlockDelta -> ev.threadId
                is UserEvent.BlockFinished -> ev.threadId
                is UserEvent.WorkedItemStarted -> ev.threadId
                is UserEvent.WorkedItemDelta -> ev.threadId
                is UserEvent.WorkedItemFinished -> ev.threadId
                is UserEvent.InteractionRequired -> ev.threadId
                is UserEvent.InteractionResolved -> ev.threadId
                is UserEvent.UsageUpdated -> ev.threadId
                is UserEvent.CompactionStarted -> ev.threadId
                is UserEvent.CompactionFinished -> ev.threadId
                is UserEvent.StatusUpdated -> ev.threadId
                else -> null
            }
            if (targetId == loadingId) {
                pendingLoadEvents.add(ev)
                return
            }
        }
        when (ev) {
            is UserEvent.ThreadCreated -> {
                sessionsController.upsertThread(ev.thread)
            }
            is UserEvent.ThreadUpdated -> {
                sessionsController.upsertThread(ev.thread)
                val current = chatState.value
                if (current.threadId == ev.thread.id && ev.seq > current.appliedSeq) {
                    if (threadConfigJob?.isActive != true) {
                        applyRemoteModelChange(ev.thread.modelId, ev.thread.thinkingLevel)
                    }
                    chatState.update { state ->
                        if (state.threadId != ev.thread.id || ev.seq <= state.appliedSeq) return@update state
                        state.copy(
                            thread = ev.thread,
                            taskStatus = ev.thread.taskStatus,
                            promptTokens = ev.thread.lastPromptTokens,
                            appliedSeq = ev.seq
                        )
                    }
                }
            }
            is UserEvent.ThreadDeleted -> {
                sessionsController.removeDeleted(ev.threadId)
                if (chatState.value.threadId == ev.threadId) {
                    newChat()
                }
            }
            is UserEvent.RunStarted -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    state.copy(
                        activeRun = ev.run,
                        pendingInteractions = emptyList(),
                        appliedSeq = ev.seq,
                        errorMessage = null
                    )
                }
            }
            is UserEvent.RunFinished -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    state.copy(
                        activeRun = ev.run,
                        pendingInteractions = emptyList(),
                        appliedSeq = ev.seq,
                        compacting = false,
                        errorMessage = if (ev.run.status == RunStatus.FAILED) ev.run.errorMessage ?: "Run failed" else null,
                    )
                }
            }
            is UserEvent.BlockStarted -> applyBlockEvent(ev.threadId, ev.seq, ev.block)
            is UserEvent.BlockFinished -> applyBlockEvent(ev.threadId, ev.seq, ev.block)
            is UserEvent.BlockDelta -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    val idx = state.blocks.indexOfFirst { it.id == ev.blockId }
                    if (idx < 0) return@update state.copy(appliedSeq = ev.seq)
                    val target = state.blocks[idx] as? TimelineBlock.Response
                        ?: return@update state.copy(appliedSeq = ev.seq)
                    val updated = state.blocks.toMutableList()
                    updated[idx] = target.copy(text = target.text + ev.delta)
                    state.copy(blocks = updated, appliedSeq = ev.seq)
                }
            }
            is UserEvent.WorkedItemStarted -> applyWorkedItemEvent(ev.threadId, ev.seq, ev.blockId, ev.item)
            is UserEvent.WorkedItemFinished -> applyWorkedItemEvent(ev.threadId, ev.seq, ev.blockId, ev.item)
            is UserEvent.WorkedItemDelta -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    val updated = updateWorkedBlock(state.blocks, ev.blockId) { items ->
                        val itemIdx = items.indexOfFirst { it.id == ev.itemId }
                        if (itemIdx < 0) items
                        else {
                            val thought = items[itemIdx] as? WorkedItem.Thought ?: return@updateWorkedBlock items
                            items.toMutableList().also { it[itemIdx] = thought.copy(text = thought.text + ev.delta) }
                        }
                    }
                    state.copy(blocks = updated, appliedSeq = ev.seq)
                }
            }
            is UserEvent.InteractionRequired -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    val next = if (state.pendingInteractions.any { it.id == ev.interaction.id }) state.pendingInteractions
                    else state.pendingInteractions + ev.interaction
                    state.copy(
                        pendingInteractions = next,
                        activeRun = state.activeRun?.copy(status = RunStatus.WAITING_INTERACTION),
                        appliedSeq = ev.seq,
                    )
                }
            }
            is UserEvent.InteractionResolved -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    resolveInteraction(state, ev.interaction.id, ev.seq)
                }
            }
            is UserEvent.UsageUpdated -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    state.copy(
                        promptTokens = ev.promptTokens,
                        contextWindow = ev.contextWindow,
                        appliedSeq = ev.seq,
                    )
                }
            }
            is UserEvent.CompactionStarted -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    state.copy(
                        blocks = upsertBlock(state.blocks, ev.block),
                        compacting = true,
                        appliedSeq = ev.seq,
                    )
                }
            }
            is UserEvent.CompactionFinished -> {
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    val comp = ev.block as? TimelineBlock.Compaction
                    val nextCtx = comp?.contextWindow?.takeIf { it > 0L } ?: state.contextWindow
                    state.copy(
                        blocks = upsertBlock(state.blocks, ev.block),
                        compacting = false,
                        promptTokens = comp?.tokensAfter ?: state.promptTokens,
                        contextWindow = nextCtx,
                        appliedSeq = ev.seq,
                    )
                }
            }
            is UserEvent.StatusUpdated -> {
                sessionsController.applyTaskStatus(ev.threadId, ev.status)
                chatState.update { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@update state
                    state.copy(
                        taskStatus = ev.status,
                        appliedSeq = ev.seq,
                    )
                }
            }
            else -> Unit
        }
    }

    private fun applyBlockEvent(threadId: String, seq: Long, block: TimelineBlock) {
        chatState.update { state ->
            if (state.threadId != threadId || seq <= state.appliedSeq) return@update state
            state.copy(blocks = upsertBlock(state.blocks, block), appliedSeq = seq)
        }
    }

    private fun applyWorkedItemEvent(threadId: String, seq: Long, blockId: String, item: WorkedItem) {
        chatState.update { state ->
            if (state.threadId != threadId || seq <= state.appliedSeq) return@update state
            val updated = updateWorkedBlock(state.blocks, blockId) { items ->
                if (items.any { it.id == item.id }) items.map { if (it.id == item.id) item else it }
                else items + item
            }
            state.copy(blocks = updated, appliedSeq = seq)
        }
    }

    private fun applyRemoteModelChange(modelId: String?, thinking: ThinkingLevel?) {
        _modelUi.update { cur ->
            if (cur.models.isEmpty()) return@update cur
            val nextModel = modelId?.let { id -> cur.models.firstOrNull { it.id == id } }
                ?: cur.models.firstOrNull { it.id == cur.selectedModelId }
                ?: return@update cur
            val nextEffort = resolveThinkingEffort(nextModel, thinking ?: cur.thinkingEffort)
            cur.copy(selectedModelId = nextModel.id, thinkingEffort = nextEffort)
        }
    }

    suspend fun startDictation(onEvent: (DictationEvent) -> Unit): Result<Unit> =
        runCatchingSuspend { core.dictationStart(onEvent) }

    fun pushDictationPcm(pcm16: ByteArray) = core.dictationPushPcm(pcm16)
    fun stopDictation() = core.dictationStop()
    fun cancelDictation() = core.dictationCancel()

    fun shutdown() {
        loadJob?.cancel()
        threadConfigJob?.cancel()
        cancelDictation()
    }

    private fun upsertBlock(blocks: List<TimelineBlock>, block: TimelineBlock): List<TimelineBlock> {
        val idx = blocks.indexOfFirst { it.id == block.id }
        if (idx >= 0) {
            val prevSeq = blocks[idx].seq
            val next = blocks.toMutableList()
            next[idx] = block
            return if (prevSeq == block.seq) next else next.sortedBy { it.seq }
        }
        val next = blocks + block
        return if (blocks.isEmpty() || block.seq >= blocks.last().seq) next else next.sortedBy { it.seq }
    }

    private inline fun updateWorkedBlock(
        blocks: List<TimelineBlock>,
        blockId: String,
        transform: (List<WorkedItem>) -> List<WorkedItem>,
    ): List<TimelineBlock> {
        val idx = blocks.indexOfFirst { it.id == blockId }
        if (idx < 0) return blocks
        val worked = blocks[idx] as? TimelineBlock.Worked ?: return blocks
        val nextItems = transform(worked.items)
        if (nextItems === worked.items) return blocks
        return blocks.toMutableList().also { it[idx] = worked.copy(items = nextItems) }
    }
}
