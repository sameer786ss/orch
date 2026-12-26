package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import com.orch.app.chat.TimelineProjector
import com.orch.app.chat.TimelineRows
import com.orch.app.chat.TimelineSnapshot
import com.orch.app.data.OrchClientBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.clientConstants
import com.orch.app.data.runCoreCatching
import com.orch.app.data.seqLong
import com.orch.app.data.threadIdOrNull
import com.orch.app.data.toUiMessage
import com.orch.app.voice.VoicePromptRecorder
import io.sentry.Sentry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import uniffi.orch_client.ClientAttachmentCandidate
import uniffi.orch_client.ClientTranscriptionHandle
import uniffi.orch_client.TimelineEngine
import uniffi.orch_client.TranscriptionListener
import uniffi.orch_client.validateAttachments
import uniffi.orch_protocol.ApprovalDecision
import uniffi.orch_protocol.ClientLimitsDto
import uniffi.orch_protocol.CompactionStatus
import uniffi.orch_protocol.ModelModalitiesDto
import uniffi.orch_protocol.ModelOptionDto
import uniffi.orch_protocol.RunStatus
import uniffi.orch_protocol.ThinkingLevel
import uniffi.orch_protocol.TimelineBlockBody
import uniffi.orch_protocol.UserEventDto
import uniffi.orch_protocol.UserEventPayload
import java.util.UUID
import kotlin.math.sqrt

class ChatStreamController(
    private val scope: CoroutineScope,
    private val core: OrchClientBridge,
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

    private var limits: ClientLimitsDto? = null
    private var loadJob: Job? = null
    private var threadConfigJob: Job? = null
    private var loadingThreadId: String? = null
    private var userChangedModel = false
    private var userChangedEffort = false
    private var defaultModelId: String? = null
    private var defaultThinkingEffort: ThinkingLevel? = null
    private val pendingLoadEvents = mutableListOf<UserEventDto>()

    private var dictationToken = 0
    private var dictationHandle: ClientTranscriptionHandle? = null
    private var dictationStartJob: Job? = null
    private var dictationDrainJob: Job? = null
    private var dictationElapsedJob: Job? = null

    private fun activeLimits(): ClientLimitsDto = limits ?: clientConstants.attachmentLimits

    fun selectedModalities(): ModelModalitiesDto {
        val selectedId = modelUi.value.selectedModelId
        return modelUi.value.models.firstOrNull { it.id == selectedId }?.modalities
            ?: clientConstants.modelCatalog.firstOrNull { it.id == selectedId }?.modalities
            ?: ModelModalitiesDto(image = false, file = false)
    }

    private val timelineEngine = TimelineEngine()
    private var timelineRevision = 0L
    private var timelineHistoryVersion = 0L
    val rows: StateFlow<TimelineRows?> field = MutableStateFlow(null)

    init {
        scope.launch(Dispatchers.Default) {
            val projector = TimelineProjector()
            var previous: ChatUi? = null
            chat.collect { next ->
                val old = previous
                if (old == null || old.conversationKey != next.conversationKey ||
                    old.timeline !== next.timeline || old.activeRun?.status != next.activeRun?.status ||
                    old.errorMessage != next.errorMessage
                ) {
                    val result = projector.project(next.conversationKey, next.timeline, next.activeRun?.status, next.errorMessage)
                    val current = chat.value
                    if (current.conversationKey == result.conversation &&
                        current.timeline.revision == result.revision &&
                        current.activeRun?.status == next.activeRun?.status && current.errorMessage == next.errorMessage
                    ) {
                        rows.value = result
                    }
                    previous = next
                }
            }
        }
    }

    private inline fun updateChat(transform: (ChatUi) -> ChatUi) {
        chat.value = transform(chat.value)
    }

    private fun snapshotFromEngine(bumpHistory: Boolean = false): TimelineSnapshot {
        if (bumpHistory) timelineHistoryVersion++
        timelineRevision++
        return TimelineSnapshot.fromBlocks(
            blocks = timelineEngine.blocks().sortedBy { it.seq },
            revision = timelineRevision,
            historyVersion = timelineHistoryVersion,
        )
    }

    fun setLimits(next: ClientLimitsDto) {
        limits = next
    }

    fun applyModels(list: List<ModelOptionDto>, savedModelId: String?, savedEffort: ThinkingLevel?) {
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
            ?: clientConstants.modelCatalog.firstOrNull { it.id == modelId }?.contextWindow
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
                runCoreCatching {
                    core.api.updateThread(threadId, title = null, modelId = modelId, thinkingLevel = effort)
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
                workspaceUri = workspaceUri.ifBlank { clientConstants.cloudDefaultWorkspace },
                workspaceLabel = workspaceLabel.ifBlank { clientConstants.defaultWorkspaceLabel },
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
        timelineEngine.clear()
        val uri = workspaceUri.ifBlank { clientConstants.cloudDefaultWorkspace }
        val label = workspaceLabel.ifBlank { clientConstants.defaultWorkspaceLabel }
        chat.value = ChatUi(
            timeline = snapshotFromEngine(bumpHistory = true),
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
        if (!sameThread || previous.timeline.blocks.isEmpty()) {
            timelineEngine.clear()
            chat.value = ChatUi(
                timeline = snapshotFromEngine(bumpHistory = true),
                conversationKey = if (sameThread) previous.conversationKey else UUID.randomUUID().toString(),
                threadId = cleanId,
                thread = cached,
                workspaceUri = fallbackUri,
                workspaceLabel = fallbackLabel,
                loading = true,
            )
        }

        loadJob = scope.launch {
            runCoreCatching { core.api.getThread(cleanId) }
                .onSuccess { snap ->
                    if (chat.value.threadId != cleanId) return@onSuccess
                    sessionsController.upsertThread(snap.thread)
                    onWorkspaceResolved(snap.thread.workspaceUri, snap.thread.workspaceLabel)
                    applyRemoteModelChange(snap.thread.modelId, snap.thread.thinkingLevel)
                    timelineEngine.loadSnapshot(snap)
                    if (chat.value.threadId != cleanId) return@onSuccess
                    val buffered = pendingLoadEvents.toList()
                    loadingThreadId = null
                    pendingLoadEvents.clear()
                    updateChat {
                        if (it.threadId != cleanId) return@updateChat it
                        it.copy(
                            thread = snap.thread,
                            activeRun = snap.activeRun,
                            taskStatus = snap.thread.taskStatus,
                            timeline = snapshotFromEngine(bumpHistory = true),
                            pendingInteractions = snap.pendingInteractions,
                            appliedSeq = snap.snapshotSeq.toLong(),
                            promptTokens = snap.thread.lastPromptTokens,
                            cachedTokens = snap.thread.lastCachedTokens,
                            totalInputTokens = snap.thread.totalInputTokens,
                            totalOutputTokens = snap.thread.totalOutputTokens,
                            totalReasoningTokens = snap.thread.totalReasoningTokens,
                            totalCachedTokens = snap.thread.totalCachedTokens,
                            contextWindow = resolveContextWindow(snap.thread.modelId),
                            workspaceUri = snap.thread.workspaceUri,
                            workspaceLabel = snap.thread.workspaceLabel,
                            compacting = snap.blocks.any { b ->
                                val body = b.body
                                body is TimelineBlockBody.Compaction && body.status == CompactionStatus.RUNNING
                            },
                            loading = false,
                            loadError = null,
                            errorMessage = if (snap.activeRun?.status == RunStatus.FAILED) snap.activeRun?.errorMessage ?: "Run failed" else null,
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
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "chat")
                        scope.setTag("orch.action", "open_thread")
                    }
                    updateChat {
                        if (it.threadId != cleanId) return@updateChat it
                        it.copy(
                            loading = false,
                            loadError = err.toUiMessage(),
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
        if (!current.canSend) return false
        if (trimmed.isEmpty() && pendingFiles.isEmpty()) return false

        val expectedThreadId = current.threadId
        val startConversationKey = current.conversationKey
        var targetThreadId = expectedThreadId
        updateChat { it.copy(sending = true, errorMessage = null) }
        attachments.value = emptyList()

        return scope.async {
            runCoreCatching {
                val attachmentsDto = uploader.encodeAll(pendingFiles, activeLimits())
                val afterEncode = chat.value
                if (afterEncode.conversationKey != startConversationKey || afterEncode.threadId != expectedThreadId) {
                    return@runCoreCatching false
                }
                val modelId = modelUi.value.selectedModelId.takeIf { it.isNotBlank() }
                val thinking = modelUi.value.thinkingEffort

                val threadId: String = if (expectedThreadId != null) {
                    expectedThreadId
                } else {
                    val created = core.api.createThread(
                        workspaceUri = afterEncode.workspaceUri,
                        modelId = modelId,
                        thinkingLevel = thinking,
                    )
                    sessionsController.upsertThread(created)
                    if (chat.value.conversationKey != startConversationKey || chat.value.threadId != null) {
                        return@runCoreCatching false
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
                        text = trimmed.ifEmpty { "See attached files." },
                        attachments = attachmentsDto,
                    )
                } else {
                    val started = core.api.startRun(
                        threadId = threadId,
                        text = trimmed,
                        attachments = attachmentsDto,
                        modelId = modelId,
                        thinkingLevel = thinking,
                    )
                    timelineEngine.appendOptimisticRun(started.run, started.userBlock)
                    updateChat { state ->
                        if (state.threadId != threadId || state.conversationKey != startConversationKey) return@updateChat state
                        val nextRun = when {
                            state.activeRun == null -> started.run
                            state.activeRun.id == started.run.id &&
                                (state.activeRun.status == RunStatus.RUNNING || state.activeRun.status == RunStatus.WAITING_INTERACTION) -> started.run
                            else -> state.activeRun
                        }
                        state.copy(
                            activeRun = nextRun,
                            timeline = snapshotFromEngine(),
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
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "chat")
                        scope.setTag("orch.action", "send")
                    }
                    val stillOnSameThread = chat.value.conversationKey == startConversationKey &&
                        (chat.value.threadId == targetThreadId || (expectedThreadId == null && chat.value.threadId == null))
                    if (stillOnSameThread) {
                        restoreAttachments(pendingFiles)
                        updateChat { it.copy(sending = false, errorMessage = err.toUiMessage()) }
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
            runCoreCatching { core.api.cancelRun(runId) }
                .onFailure { reportError(it) }
        }
    }

    fun respondApproval(interactionId: String, decision: ApprovalDecision) =
        sendInteractionResponse(interactionId, decision = decision, answer = null)

    fun respondQuestion(interactionId: String, answer: String) {
        val trimmed = answer.trim()
        if (trimmed.isEmpty()) return
        sendInteractionResponse(interactionId, decision = null, answer = trimmed)
    }

    private fun sendInteractionResponse(
        interactionId: String,
        decision: ApprovalDecision?,
        answer: String?,
    ) {
        val threadId = chat.value.threadId
        if (interactionId in submittingInteractions.value) return
        submittingInteractions.update { it + interactionId }
        scope.launch {
            runCoreCatching {
                core.api.respondInteraction(
                    interactionId = interactionId,
                    decision = decision,
                    answer = answer,
                    actionToken = null
                )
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
            runCoreCatching { core.api.deleteThread(threadId) }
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

    fun addAttachments(uris: List<Uri>, conversationKey: String?) {
        if (uris.isEmpty() || conversationKey != chat.value.conversationKey) return
        val activeLimits = activeLimits()
        val existing = attachments.value.mapTo(HashSet()) { it.uri }
        val pending = uris.filterNot { it in existing }
        if (pending.isEmpty()) return
        scope.launch {
            val described = coroutineScope {
                pending.map { uri ->
                    async(Dispatchers.IO) { uploader.describe(uri) }
                }.awaitAll().filterNotNull()
            }
            if (conversationKey != chat.value.conversationKey) return@launch
            if (described.isEmpty()) {
                emitNotice("Unable to read the selected attachment.")
                return@launch
            }
            val currentList = attachments.value
            val candidates = described.map { desc ->
                ClientAttachmentCandidate(
                    id = desc.uri.toString(),
                    name = desc.name,
                    sizeBytes = desc.size,
                    mime = desc.mime,
                    path = desc.uri.toString(),
                )
            }
            val validation = validateAttachments(
                existingPaths = currentList.map { it.uri.toString() },
                existingTotalBytes = currentList.sumOf { it.size },
                candidates = candidates,
                limits = activeLimits,
                modalities = selectedModalities(),
            )
            validation.errorMessage?.let(emitNotice)
            if (validation.acceptedIds.isNotEmpty()) {
                val acceptedSet = validation.acceptedIds.toHashSet()
                val added = described.filter { it.uri.toString() in acceptedSet }
                attachments.update { cur ->
                    val currentUris = cur.mapTo(HashSet()) { it.uri }
                    cur + added.filterNot { it.uri in currentUris }
                }
            }
        }
    }

    fun removeAttachment(uri: Uri) {
        attachments.update { list -> list.filterNot { it.uri == uri } }
    }

    fun applyUserEvent(event: UserEventDto) {
        val loadingId = loadingThreadId
        if (loadingId != null) {
            val targetId = event.threadIdOrNull()
            if (targetId == loadingId && event.payload !is UserEventPayload.ThreadDeleted) {
                pendingLoadEvents.add(event)
                return
            }
        }
        val seq = event.seqLong()
        when (val ev = event.payload) {
            is UserEventPayload.ThreadCreated -> {
                sessionsController.upsertThread(ev.thread)
            }
            is UserEventPayload.ThreadUpdated -> {
                sessionsController.upsertThread(ev.thread)
                val current = chat.value
                if (current.threadId == ev.thread.id && seq > current.appliedSeq) {
                    if (threadConfigJob?.isActive != true) {
                        applyRemoteModelChange(ev.thread.modelId, ev.thread.thinkingLevel)
                    }
                    updateChat { state ->
                        if (state.threadId != ev.thread.id || seq <= state.appliedSeq) return@updateChat state
                        state.copy(
                            thread = ev.thread,
                            taskStatus = ev.thread.taskStatus,
                            promptTokens = ev.thread.lastPromptTokens,
                            cachedTokens = ev.thread.lastCachedTokens,
                            totalInputTokens = ev.thread.totalInputTokens,
                            totalOutputTokens = ev.thread.totalOutputTokens,
                            totalReasoningTokens = ev.thread.totalReasoningTokens,
                            totalCachedTokens = ev.thread.totalCachedTokens,
                            appliedSeq = seq
                        )
                    }
                }
            }
            is UserEventPayload.ThreadDeleted -> {
                sessionsController.removeDeleted(ev.threadId)
                if (chat.value.threadId == ev.threadId) {
                    newChat()
                }
            }
            is UserEventPayload.RunStarted -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    state.copy(
                        activeRun = ev.run,
                        pendingInteractions = emptyList(),
                        appliedSeq = seq,
                        errorMessage = null
                    )
                }
            }
            is UserEventPayload.RunFinished -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    state.copy(
                        activeRun = ev.run,
                        pendingInteractions = emptyList(),
                        appliedSeq = seq,
                        compacting = false,
                        errorMessage = if (ev.run.status == RunStatus.FAILED) ev.run.errorMessage ?: "Run failed" else null,
                    )
                }
            }
            is UserEventPayload.BlockStarted,
            is UserEventPayload.BlockFinished,
            is UserEventPayload.BlockDelta,
            is UserEventPayload.WorkedItemStarted,
            is UserEventPayload.WorkedItemFinished,
            is UserEventPayload.WorkedItemDelta -> {
                val targetId = event.threadIdOrNull() ?: return
                updateChat { state ->
                    if (state.threadId != targetId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    state.copy(timeline = snapshotFromEngine(), appliedSeq = seq)
                }
            }
            is UserEventPayload.InteractionRequired -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    val next = if (state.pendingInteractions.any { it.id == ev.interaction.id }) state.pendingInteractions
                    else state.pendingInteractions + ev.interaction
                    state.copy(
                        pendingInteractions = next,
                        activeRun = state.activeRun?.copy(status = RunStatus.WAITING_INTERACTION),
                        appliedSeq = seq,
                    )
                }
            }
            is UserEventPayload.InteractionResolved -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    resolveInteraction(state, ev.interaction.id, seq)
                }
            }
            is UserEventPayload.UsageUpdated -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    state.copy(
                        promptTokens = ev.promptTokens,
                        cachedTokens = ev.cachedTokens,
                        totalInputTokens = ev.totalInputTokens,
                        totalOutputTokens = ev.totalOutputTokens,
                        totalReasoningTokens = ev.totalReasoningTokens,
                        totalCachedTokens = ev.totalCachedTokens,
                        contextWindow = ev.contextWindow,
                        appliedSeq = seq,
                    )
                }
            }
            is UserEventPayload.CompactionStarted -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    state.copy(
                        timeline = snapshotFromEngine(),
                        compacting = true,
                        appliedSeq = seq,
                    )
                }
            }
            is UserEventPayload.CompactionFinished -> {
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    val comp = ev.block.body as? TimelineBlockBody.Compaction
                    val nextCtx = comp?.contextWindow?.takeIf { it > 0L } ?: state.contextWindow
                    state.copy(
                        timeline = snapshotFromEngine(),
                        compacting = false,
                        promptTokens = comp?.tokensAfter ?: state.promptTokens,
                        cachedTokens = if (comp?.tokensAfter != null) 0L else state.cachedTokens,
                        contextWindow = nextCtx,
                        appliedSeq = seq,
                    )
                }
            }
            is UserEventPayload.StatusUpdated -> {
                sessionsController.applyTaskStatus(ev.threadId, ev.status)
                updateChat { state ->
                    if (state.threadId != ev.threadId || seq <= state.appliedSeq) return@updateChat state
                    timelineEngine.applyEvent(event)
                    state.copy(
                        taskStatus = ev.status,
                        appliedSeq = seq,
                    )
                }
            }
            else -> Unit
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
        dictationHandle?.disconnect()
        dictationHandle = null
        dictationUi.value = DictationUi(connecting = true)
        dictationCommands.tryEmit(DictationCommand.ClearPartial(removeText = false))

        val listener = object : TranscriptionListener {
            override fun onTranscript(text: String, endOfTurn: Boolean, formatted: Boolean) {
                scope.launch(Dispatchers.Main.immediate) {
                    if (dictationToken != token) return@launch
                    val trimmed = text.trim()
                    if (trimmed.isNotEmpty()) {
                        dictationCommands.tryEmit(
                            if (endOfTurn && formatted) DictationCommand.Final(trimmed)
                            else DictationCommand.Partial(trimmed)
                        )
                    }
                }
            }

            override fun onError(message: String) {
                scope.launch(Dispatchers.Main.immediate) {
                    if (dictationToken != token) return@launch
                    resetDictation(notifyCancel = false, removeText = false)
                    emitNotice(message)
                }
            }

            override fun onClosed() {
                scope.launch(Dispatchers.Main.immediate) {
                    if (dictationToken != token) return@launch
                    resetDictation(notifyCancel = false, removeText = false)
                }
            }
        }

        dictationStartJob = scope.launch {
            val started = runCoreCatching {
                val tok = core.api.createTranscribeToken()
                if (dictationToken != token) return@runCoreCatching null
                core.api.openTranscription(
                    token = tok.token,
                    sampleRate = VoicePromptRecorder.SAMPLE_RATE.toUInt(),
                    listener = listener,
                )
            }
            val handle = started.getOrNull()
            if (dictationToken != token || handle == null) {
                handle?.disconnect()
                if (dictationToken == token && started.isFailure) {
                    resetDictation(notifyCancel = false, removeText = false)
                    emitNotice(started.exceptionOrNull()?.toUiMessage() ?: "Dictation connection failed.")
                }
                return@launch
            }
            dictationHandle = handle
            val result = recorder.start(
                onChunk = { bytes ->
                    if (dictationToken == token) {
                        runBlocking { runCoreCatching { handle.sendPcm16(bytes) } }
                        val level = pcmLevel(bytes)
                        scope.launch(Dispatchers.Main.immediate) {
                            if (dictationToken == token && dictationUi.value.recording) {
                                dictationLevels.update { it.drop(1) + level }
                            }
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
                handle.disconnect()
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
        val handle = dictationHandle
        dictationElapsedJob?.cancel()
        dictationElapsedJob = null
        dictationUi.update { it.copy(recording = false, stopping = true) }
        recorder.stop()
        if (handle != null) {
            scope.launch { runCoreCatching { handle.terminate() } }
        }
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
        val handle = dictationHandle
        dictationHandle = null
        dictationToken += 1
        dictationStartJob?.cancel()
        dictationStartJob = null
        dictationDrainJob?.cancel()
        dictationDrainJob = null
        dictationElapsedJob?.cancel()
        dictationElapsedJob = null
        recorder.stop()
        if (notifyCancel && wasActive) {
            handle?.disconnect()
        }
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
