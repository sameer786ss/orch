package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import com.orch.app.chat.rowsOfTimeline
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
import com.orch.app.voice.VoicePromptRecorder
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID
import kotlin.math.sqrt

class ChatStreamController(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val preferences: OrchPreferences,
    resolver: ContentResolver,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val sessionsController: SessionsController,
    private val onWorkspaceResolved: (workspaceUri: String, workspaceLabel: String) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val reportError: (Throwable) -> Unit
) {
    private val uploader = ChatAttachmentUploader(resolver)
    private val recorder = VoicePromptRecorder()

    val modelUi: StateFlow<ModelUi> field = MutableStateFlow(ModelUi())
    val chat: StateFlow<ChatUi> field = MutableStateFlow(ChatUi())
    val attachments: StateFlow<List<PendingAttachment>> field = MutableStateFlow(emptyList())
    val submittingInteractions: StateFlow<Set<String>> field = MutableStateFlow(emptySet())
    val dictationUi: StateFlow<DictationUi> field = MutableStateFlow(DictationUi())
    val dictationLevels: StateFlow<List<Float>> field = MutableStateFlow(EmptyDictationLevels)
    val dictationCommands: SharedFlow<DictationCommand> field = MutableSharedFlow(extraBufferCapacity = 32)

    private var limits: ClientLimits? = null
    private var loadJob: Job? = null
    private var threadConfigJob: Job? = null
    private var loadingThreadId: String? = null
    private var userChangedModel = false
    private var userChangedEffort = false
    private var defaultModelId: String? = null
    private var defaultThinkingEffort: ThinkingLevel? = null
    private val pendingLoadEvents = mutableListOf<UserEvent>()

    private var dictationToken = 0
    private var dictationStartJob: Job? = null
    private var dictationDrainJob: Job? = null
    private var dictationElapsedJob: Job? = null

    private fun activeLimits(): ClientLimits = limits ?: ClientLimits(
        maxAttachmentTotalBytes = OrchConstants.MAX_ATTACHMENT_TOTAL_BYTES,
        maxAttachmentFileBytes = OrchConstants.MAX_ATTACHMENT_SOURCE_BYTES,
        maxAttachmentCount = OrchConstants.MAX_ATTACHMENT_COUNT.toLong(),
        imageExtensions = OrchConstants.IMAGE_ATTACHMENT_EXTENSIONS.toList(),
    )

    private inline fun updateChat(transform: (ChatUi) -> ChatUi) {
        chat.update { prev ->
            val next = transform(prev)
            if (next.blocks === prev.blocks &&
                next.activeRun?.status == prev.activeRun?.status &&
                next.errorMessage == prev.errorMessage
            ) {
                next
            } else {
                next.copy(rows = rowsOfTimeline(next.blocks, next.activeRun?.status, next.errorMessage))
            }
        }
    }

    fun setLimits(next: ClientLimits) {
        limits = next
    }

    fun applyModels(list: List<ModelOption>, savedModelId: String?, savedEffort: ThinkingLevel?) {
        if (list.isEmpty()) return
        val current = modelUi.value
        val preferredId = if (userChangedModel) current.selectedModelId else (savedModelId ?: current.selectedModelId)
        val selected = list.firstOrNull { it.id == preferredId } ?: list.first()
        val preferredEffort = if (userChangedEffort) current.thinkingEffort else (savedEffort ?: current.thinkingEffort)
        val effort = resolveThinkingEffort(selected, preferredEffort)
        if (!userChangedModel) defaultModelId = selected.id
        if (!userChangedEffort) defaultThinkingEffort = effort
        modelUi.value = ModelUi(models = list, selectedModelId = selected.id, thinkingEffort = effort)
    }

    private fun resolveContextWindow(modelId: String?): Long =
        modelUi.value.models.firstOrNull { it.id == modelId }?.contextWindow
            ?: OrchConstants.MODEL_CATALOG.firstOrNull { it.id == modelId }?.contextWindow
            ?: 0L

    private fun persistModelConfig(
        threadId: String?,
        prevModelId: String,
        prevEffort: ThinkingLevel,
    ) {
        val snap = modelUi.value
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
                    modelUi.update { cur ->
                        if (chat.value.threadId == threadId && cur.selectedModelId == modelId && cur.thinkingEffort == effort) {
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
        val current = modelUi.value
        val model = current.models.firstOrNull { it.id == id } ?: return
        val nextEffort = resolveThinkingEffort(model, current.thinkingEffort)
        userChangedModel = true
        defaultModelId = model.id
        defaultThinkingEffort = nextEffort
        modelUi.value = current.copy(selectedModelId = model.id, thinkingEffort = nextEffort)
        persistModelConfig(chat.value.threadId, current.selectedModelId, current.thinkingEffort)
    }

    fun selectThinkingEffort(effort: ThinkingLevel) {
        val current = modelUi.value
        val model = current.models.firstOrNull { it.id == current.selectedModelId } ?: return
        val resolved = resolveThinkingEffort(model, effort)
        userChangedEffort = true
        defaultThinkingEffort = resolved
        modelUi.value = current.copy(thinkingEffort = resolved)
        persistModelConfig(chat.value.threadId, current.selectedModelId, current.thinkingEffort)
    }

    fun onWorkspaceSelected(workspaceUri: String, workspaceLabel: String) {
        if (chat.value.threadId != null) return
        updateChat {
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
        cancelDictation()
        val uri = workspaceUri.ifBlank { OrchConstants.CLOUD_DEFAULT_WORKSPACE }
        val label = workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }
        chat.value = ChatUi(
            workspaceUri = uri,
            workspaceLabel = label,
        )
        attachments.value = emptyList()
        modelUi.update { cur ->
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
        val previous = chat.value
        val sameThread = previous.threadId == cleanId
        if (!force && sameThread && !previous.loading && !previous.loadFailed) return
        loadJob?.cancel()
        if (!sameThread) {
            attachments.value = emptyList()
            cancelDictation()
        }
        val cached = workspaceState.value.sessions.firstOrNull { it.id == cleanId }
        val fallbackUri = cached?.workspaceUri ?: workspaceState.value.activeWorkspaceUri
        val fallbackLabel = cached?.workspaceLabel ?: workspaceState.value.activeWorkspaceLabel
        loadingThreadId = cleanId
        pendingLoadEvents.clear()
        if (!sameThread || previous.loading || previous.loadFailed) {
            chat.value = ChatUi(
                conversationKey = if (sameThread) previous.conversationKey else UUID.randomUUID().toString(),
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
                    if (chat.value.threadId != cleanId) return@onSuccess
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
                    updateChat {
                        if (it.threadId != cleanId) return@updateChat it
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
                    if (chat.value.threadId == cleanId) {
                        loadingThreadId = null
                        pendingLoadEvents.clear()
                    }
                    OrchSentry.captureError(err, area = "chat", action = "open_thread")
                    updateChat {
                        if (it.threadId != cleanId) return@updateChat it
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
        val currentId = chat.value.threadId ?: return
        openThread(currentId, force = true)
    }

    suspend fun send(text: String): Boolean {
        val trimmed = text.trim()
        val pendingFiles = attachments.value
        val current = chat.value
        if (current.sending || current.loading || current.loadFailed) return false
        if (trimmed.isEmpty() && pendingFiles.isEmpty()) return false

        val expectedThreadId = current.threadId
        val startConversationKey = current.conversationKey
        var targetThreadId = expectedThreadId
        updateChat { it.copy(sending = true, errorMessage = null) }
        attachments.value = emptyList()

        return scope.async {
            runCatchingSuspend {
                val attachmentsDto = uploader.encodeAll(pendingFiles, activeLimits())
                val afterEncode = chat.value
                if (afterEncode.conversationKey != startConversationKey || afterEncode.threadId != expectedThreadId) {
                    return@runCatchingSuspend false
                }
                val modelId = modelUi.value.selectedModelId.takeIf { it.isNotBlank() }
                val thinking = modelUi.value.thinkingEffort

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
                    if (chat.value.conversationKey != startConversationKey || chat.value.threadId != null) {
                        return@runCatchingSuspend false
                    }
                    targetThreadId = created.id
                    updateChat {
                        it.copy(
                            threadId = created.id,
                            thread = created,
                            contextWindow = resolveContextWindow(created.modelId),
                            errorMessage = null,
                        )
                    }
                    created.id
                }
                if (chat.value.streaming) {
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
                    updateChat { state ->
                        if (state.threadId != threadId) return@updateChat state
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
                    val stillOnSameThread = chat.value.conversationKey == startConversationKey &&
                        (chat.value.threadId == targetThreadId || (expectedThreadId == null && chat.value.threadId == null))
                    if (stillOnSameThread) {
                        updateChat { it.copy(sending = false) }
                        if (!accepted) restoreAttachments(pendingFiles)
                    }
                    accepted
                },
                onFailure = { err ->
                    OrchSentry.captureError(err, area = "chat", action = "send")
                    val stillOnSameThread = chat.value.conversationKey == startConversationKey &&
                        (chat.value.threadId == targetThreadId || (expectedThreadId == null && chat.value.threadId == null))
                    if (stillOnSameThread) {
                        restoreAttachments(pendingFiles)
                        updateChat { it.copy(sending = false, errorMessage = err.toApiError().message) }
                    }
                    false
                }
            )
        }.await()
    }

    private fun restoreAttachments(pendingFiles: List<PendingAttachment>) {
        if (pendingFiles.isEmpty()) return
        attachments.update { cur ->
            val uris = cur.mapTo(HashSet()) { it.uri }
            pendingFiles.filterNot { it.uri in uris } + cur
        }
    }

    fun stop() {
        val current = chat.value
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
        val threadId = chat.value.threadId
        if (interactionId in submittingInteractions.value) return
        submittingInteractions.update { it + interactionId }
        scope.launch {
            runCatchingSuspend {
                core.api.respondInteraction(interactionId, body)
            }.onSuccess {
                updateChat { state ->
                    if (state.threadId != threadId) state else resolveInteraction(state, interactionId)
                }
            }.onFailure { err ->
                reportError(err)
            }
            submittingInteractions.update { it - interactionId }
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
                    if (chat.value.threadId == threadId) {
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
        val existing = attachments.value.mapTo(HashSet()) { it.uri }
        scope.launch {
            val described = withContext(Dispatchers.IO) {
                uris.mapNotNull { uri ->
                    if (uri in existing) null else uploader.describe(uri, activeLimits)
                }
            }
            val selectedId = modelUi.value.selectedModelId
            val modelSupportsVision = modelUi.value.models.firstOrNull { it.id == selectedId }?.vision
                ?: OrchConstants.MODEL_CATALOG.firstOrNull { it.id == selectedId }?.vision
                ?: false
            var runningBytes = attachments.value.sumOf { it.size }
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
                attachments.update { current ->
                    val currentUris = current.mapTo(HashSet()) { it.uri }
                    current + added.filterNot { it.uri in currentUris }
                }
            }
        }
    }

    fun removeAttachment(uri: Uri) {
        attachments.update { list -> list.filterNot { it.uri == uri } }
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
                val current = chat.value
                if (current.threadId == ev.thread.id && ev.seq > current.appliedSeq) {
                    if (threadConfigJob?.isActive != true) {
                        applyRemoteModelChange(ev.thread.modelId, ev.thread.thinkingLevel)
                    }
                    updateChat { state ->
                        if (state.threadId != ev.thread.id || ev.seq <= state.appliedSeq) return@updateChat state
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
                if (chat.value.threadId == ev.threadId) {
                    newChat()
                }
            }
            is UserEvent.RunStarted -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
                    state.copy(
                        activeRun = ev.run,
                        pendingInteractions = emptyList(),
                        appliedSeq = ev.seq,
                        errorMessage = null
                    )
                }
            }
            is UserEvent.RunFinished -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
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
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
                    val idx = state.blocks.indexOfFirst { it.id == ev.blockId }
                    if (idx < 0) return@updateChat state.copy(appliedSeq = ev.seq)
                    val target = state.blocks[idx] as? TimelineBlock.Response
                        ?: return@updateChat state.copy(appliedSeq = ev.seq)
                    val updated = state.blocks.toMutableList()
                    updated[idx] = target.copy(text = target.text + ev.delta)
                    state.copy(blocks = updated, appliedSeq = ev.seq)
                }
            }
            is UserEvent.WorkedItemStarted -> applyWorkedItemEvent(ev.threadId, ev.seq, ev.blockId, ev.item)
            is UserEvent.WorkedItemFinished -> applyWorkedItemEvent(ev.threadId, ev.seq, ev.blockId, ev.item)
            is UserEvent.WorkedItemDelta -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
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
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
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
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
                    resolveInteraction(state, ev.interaction.id, ev.seq)
                }
            }
            is UserEvent.UsageUpdated -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
                    state.copy(
                        promptTokens = ev.promptTokens,
                        contextWindow = ev.contextWindow,
                        appliedSeq = ev.seq,
                    )
                }
            }
            is UserEvent.CompactionStarted -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
                    state.copy(
                        blocks = upsertBlock(state.blocks, ev.block),
                        compacting = true,
                        appliedSeq = ev.seq,
                    )
                }
            }
            is UserEvent.CompactionFinished -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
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
                updateChat { state ->
                    if (state.threadId != ev.threadId || ev.seq <= state.appliedSeq) return@updateChat state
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
        updateChat { state ->
            if (state.threadId != threadId || seq <= state.appliedSeq) return@updateChat state
            state.copy(blocks = upsertBlock(state.blocks, block), appliedSeq = seq)
        }
    }

    private fun applyWorkedItemEvent(threadId: String, seq: Long, blockId: String, item: WorkedItem) {
        updateChat { state ->
            if (state.threadId != threadId || seq <= state.appliedSeq) return@updateChat state
            val updated = updateWorkedBlock(state.blocks, blockId) { items ->
                if (items.any { it.id == item.id }) items.map { if (it.id == item.id) item else it }
                else items + item
            }
            state.copy(blocks = updated, appliedSeq = seq)
        }
    }

    private fun applyRemoteModelChange(modelId: String?, thinking: ThinkingLevel?) {
        modelUi.update { cur ->
            if (cur.models.isEmpty()) return@update cur
            val nextModel = modelId?.let { id -> cur.models.firstOrNull { it.id == id } }
                ?: cur.models.firstOrNull { it.id == cur.selectedModelId }
                ?: return@update cur
            val nextEffort = resolveThinkingEffort(nextModel, thinking ?: cur.thinkingEffort)
            cur.copy(selectedModelId = nextModel.id, thinkingEffort = nextEffort)
        }
    }

    fun beginDictation() {
        if (dictationUi.value.listening || !chat.value.canSend) return
        val token = ++dictationToken
        dictationStartJob?.cancel()
        dictationDrainJob?.cancel()
        dictationElapsedJob?.cancel()
        dictationUi.value = DictationUi(connecting = true)
        dictationCommands.tryEmit(DictationCommand.ClearPartial(removeText = false))

        dictationStartJob = scope.launch {
            val started = runCatchingSuspend {
                core.dictationStart { event ->
                    scope.launch(Dispatchers.Main.immediate) {
                        if (dictationToken != token) return@launch
                        when (event) {
                            is DictationEvent.Partial -> dictationCommands.tryEmit(DictationCommand.Partial(event.text))
                            is DictationEvent.Final -> dictationCommands.tryEmit(DictationCommand.Final(event.text))
                            is DictationEvent.Stopped -> resetDictation(notifyCancel = false, removeText = false)
                            is DictationEvent.Error -> {
                                resetDictation(notifyCancel = false, removeText = false)
                                emitNotice(event.message)
                            }
                        }
                    }
                }
            }
            if (dictationToken != token) {
                if (started.isSuccess) core.dictationCancel()
                return@launch
            }
            if (started.isFailure) {
                resetDictation(notifyCancel = false, removeText = false)
                emitNotice(started.exceptionOrNull()?.message ?: "Dictation connection failed.")
                return@launch
            }
            val result = recorder.start(
                onChunk = { bytes ->
                    core.dictationPushPcm(bytes)
                    val level = pcmLevel(bytes)
                    scope.launch(Dispatchers.Main.immediate) {
                        if (dictationToken == token && dictationUi.value.recording) {
                            dictationLevels.update { it.drop(1) + level }
                        }
                    }
                },
                onLimit = {
                    scope.launch(Dispatchers.Main.immediate) {
                        if (dictationToken == token) finishDictation()
                    }
                },
                onError = { message ->
                    scope.launch(Dispatchers.Main.immediate) {
                        if (dictationToken == token) {
                            cancelDictation()
                            emitNotice(message)
                        }
                    }
                }
            )
            if (dictationToken != token) {
                recorder.stop()
                core.dictationCancel()
                return@launch
            }
            result
                .onSuccess {
                    dictationUi.update { it.copy(connecting = false, recording = true, elapsedSeconds = 0) }
                    dictationElapsedJob?.cancel()
                    dictationElapsedJob = scope.launch {
                        while (dictationToken == token && dictationUi.value.recording) {
                            delay(1000)
                            if (dictationToken == token && dictationUi.value.recording) {
                                dictationUi.update { it.copy(elapsedSeconds = it.elapsedSeconds + 1) }
                            }
                        }
                    }
                }
                .onFailure {
                    resetDictation(notifyCancel = true, removeText = true)
                    emitNotice(it.message ?: "Microphone unavailable")
                }
        }
    }

    fun finishDictation() {
        val current = dictationUi.value
        if (!current.recording) return
        val token = dictationToken
        dictationElapsedJob?.cancel()
        dictationElapsedJob = null
        dictationUi.update { it.copy(recording = false, stopping = true) }
        recorder.stop()
        core.dictationStop()
        dictationDrainJob?.cancel()
        dictationDrainJob = scope.launch {
            delay(1500)
            if (dictationToken == token && dictationUi.value.stopping) {
                cancelDictation()
            }
        }
    }

    fun cancelDictation() {
        if (!dictationUi.value.listening) return
        resetDictation(notifyCancel = true, removeText = true)
    }

    private fun resetDictation(notifyCancel: Boolean, removeText: Boolean) {
        val wasActive = dictationUi.value.listening
        dictationToken += 1
        dictationStartJob?.cancel()
        dictationStartJob = null
        dictationDrainJob?.cancel()
        dictationDrainJob = null
        dictationElapsedJob?.cancel()
        dictationElapsedJob = null
        recorder.stop()
        if (notifyCancel && wasActive) core.dictationCancel()
        dictationUi.value = DictationUi()
        dictationLevels.value = EmptyDictationLevels
        dictationCommands.tryEmit(DictationCommand.ClearPartial(removeText))
    }

    fun shutdown() {
        loadJob?.cancel()
        threadConfigJob?.cancel()
        cancelDictation()
        recorder.shutdown()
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

private fun pcmLevel(bytes: ByteArray): Float {
    var sum = 0.0
    var count = 0
    var i = 0
    while (i + 1 < bytes.size) {
        val sample = ((bytes[i + 1].toInt() shl 8) or (bytes[i].toInt() and 0xFF)).toShort() / 32768.0
        sum += sample * sample
        count++
        i += 2
    }
    if (count == 0) return 0f
    return (sqrt(sum / count) * 5.0).toFloat().coerceIn(0f, 1f)
}
