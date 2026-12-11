package com.orch.app.ui

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import com.orch.app.chat.ChatRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.rowsOf
import com.orch.app.data.ApiError
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchPreferences
import com.orch.app.data.runCatchingSuspend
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
import com.orch.app.protocol.ActiveTurnView
import com.orch.app.protocol.AttachmentView
import com.orch.app.protocol.BlobRef
import com.orch.app.protocol.ChatMessageView
import com.orch.app.protocol.ClientLimits
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.MessageRole
import com.orch.app.protocol.ModelInfo
import com.orch.app.protocol.SessionPatch
import com.orch.app.protocol.SessionSummary
import com.orch.app.protocol.TurnUsage
import com.orch.app.protocol.UserEvent
import java.io.File
import java.util.UUID

const val CLOUD_SCRATCH_WORKSPACE = "cloud://scratch"
const val DEFAULT_WORKSPACE_NAME = "General"

private val ModelInfo.defaultThinkingEffort: String
    get() = thinkingEfforts.firstOrNull { it.equals("low", ignoreCase = true) }
        ?: thinkingEfforts.firstOrNull()
        ?: "low"

data class ModelUi(
    val models: List<ModelInfo> = emptyList(),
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

        fun from(usage: TurnUsage): SessionTokenUsage = SessionTokenUsage(
            contextTokens = usage.contextTokens.toLong(),
            inputTokens = usage.inputTokens.toLong(),
            outputTokens = usage.outputTokens.toLong(),
            cachedTokens = usage.cachedTokens.toLong(),
            reasoningTokens = usage.reasoningTokens.toLong()
        )

        fun from(summary: SessionSummary): SessionTokenUsage = SessionTokenUsage(
            contextTokens = summary.contextTokens,
            inputTokens = summary.inputTokens,
            outputTokens = summary.outputTokens,
            cachedTokens = summary.cachedTokens,
            reasoningTokens = summary.reasoningTokens
        )
    }
}

data class ChatUi(
    val sessionId: String,
    val rows: List<ChatRow> = emptyList(),
    val streaming: Boolean = false,
    val loading: Boolean = false,
    val loadFailed: Boolean = false,
    val project: CloudProjectDto? = null,
    val projectLocked: Boolean = false,
    val usage: SessionTokenUsage = SessionTokenUsage.ZERO
) {
    val contextTokens: Long get() = usage.contextTokens
    val canSend: Boolean get() = !loadFailed
    val workspaceUri: String get() = project?.workspace ?: CLOUD_SCRATCH_WORKSPACE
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
    private val findProjectForWorkspace: (String?, List<CloudProjectDto>) -> CloudProjectDto?,
    private val loadProjects: suspend () -> List<CloudProjectDto>?,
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

    private var limits: ClientLimits? = null

    private val committedMessages = ArrayList<ChatMessageView>()
    private val committedRowPrefixes = HashMap<String, String>()
    private var committedRows: List<ChatRow> = emptyList()
    private var optimisticUser: ChatMessageView? = null
    private var optimisticPreviewUris: List<String?> = emptyList()
    private enum class TurnPhase {
        IDLE,
        UPLOADING,
        SENDING,
        STREAMING
    }

    private var activeTurn: ActiveTurnView? = null
    private var activeTurnCancelled = false
    private var turnPhase: TurnPhase = TurnPhase.IDLE
    private var lastSeq: Long = 0L
    private var earliestSeq: Long? = null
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

    fun setLimits(next: ClientLimits) {
        limits = next
    }

    fun applyModels(list: List<ModelInfo>, savedModelId: String?, savedEffort: String?) {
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

    fun onActiveProjectChanged(project: CloudProjectDto?) {
        if (!_chat.value.projectLocked) {
            _chat.update { it.copy(project = project) }
            syncSentryScope()
        }
    }

    fun onProjectDeleted(deletedProjectId: String, nextProject: CloudProjectDto?) {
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
        applyPatchInternal(core.resetSession(nextId), fromServer = false)
        turnPhase = TurnPhase.IDLE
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
        applyPatchInternal(core.resetSession(id), fromServer = false)
        turnPhase = TurnPhase.IDLE
        resetPaging()
        if (!sameSession) _attachments.value = emptyList()
        val summary = workspaceState.value.sessions.firstOrNull { it.id == id }
        val initialProject = findProjectForWorkspace(summary?.workspacePath, workspaceState.value.projects)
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
            val patch = loadedDeferred.await().getOrElse {
                reportError(it)
                _chat.update { state -> state.copy(loading = false, loadFailed = true) }
                return@launch
            }
            val freshSummary = listDeferred.await()?.firstOrNull { it.id == id } ?: summary
            freshSummary?.let { sessionUsage = SessionTokenUsage.from(it) }
            val projectList = projectsDeferred.await() ?: workspaceState.value.projects
            val matchedProject = findProjectForWorkspace(freshSummary?.workspacePath, projectList)
                ?: _chat.value.project
            onSessionProjectResolved(matchedProject?.id)
            onWorkspaceChanged(matchedProject?.workspace ?: CLOUD_SCRATCH_WORKSPACE)
            _chat.update { state -> state.copy(project = matchedProject, loading = false, loadFailed = false) }
            applyPatchInternal(patch, fromServer = true)
            publishNow()
            syncSentryScope()
            if ((patch as? SessionPatch.SessionReset)?.activeTurn != null || freshSummary?.running == true) {
                followCurrentSession(id)
            }
        }
    }

    fun loadEarlier() {
        val current = _chat.value
        if (!hasMore || loadingEarlier) return
        val id = current.sessionId
        val generation = pagingGeneration
        loadingEarlier = true
        earlierFailed = false
        publishNow()
        scope.launch {
            val result = runCatchingSuspend { core.loadOlderHistory(id, HISTORY_LIMIT) }
            if (_chat.value.sessionId != id || pagingGeneration != generation) return@launch
            loadingEarlier = false
            result.onSuccess { patch ->
                if (patch != null) applyPatchInternal(patch, fromServer = true) else hasMore = false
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
                if (described.size.toULong() > activeLimits.maxAttachmentFileBytes) {
                    emitNotice("${described.name} exceeds the file size limit.")
                    continue
                }
                additions += described
            }
            if (additions.isEmpty()) return@launch
            val combined = current + additions
            val total = combined.sumOf { it.size }
            if (total.toULong() > activeLimits.maxAttachmentTotalBytes) {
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
        if (pending.any { it.isImage } && !model.supportsImages) {
            emitNotice("${model.name} does not support image attachments.")
            return false
        }

        val sessionId = ui.sessionId
        val runId = "run-${UUID.randomUUID()}"
        val idempotencyKey = UUID.randomUUID().toString()
        val optimisticAttachments = pending.map { item ->
            AttachmentView(
                name = item.name,
                path = null,
                blobId = null,
                mimeType = null,
                sizeBytes = item.size.toULong(),
                width = null,
                height = null,
                lineRange = null,
                isImage = item.isImage
            )
        }
        val previousJob = streamJob
        val wasStreaming = ui.streaming || previousJob?.isActive == true
        val hadPendingLocalTurn = turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING
        val hadPendingSend = turnPhase == TurnPhase.SENDING
        val nextPhase = if (pending.isEmpty()) TurnPhase.SENDING else TurnPhase.UPLOADING
        val myGen = ++turnGeneration

        _attachments.value = emptyList()
        if (!wasStreaming) {
            turnPhase = nextPhase
            optimisticPreviewUris = pending.map { it.uri.toString() }
            val optimisticPatches = core.beginOptimisticTurn(sessionId, runId, prompt, optimisticAttachments)
            for (patch in optimisticPatches) applyPatchInternal(patch, fromServer = false)
            publishNow()
            stopTracking()
        } else {
            historyJob?.cancel()
            publishJob?.cancel()
        }

        ui.project?.id?.let { projectId -> scope.launch { core.warmProject(projectId) } }

        streamJob = scope.launch {
            if (wasStreaming) {
                if (hadPendingLocalTurn) {
                    core.stopSessionStream()
                    previousJob?.cancel()
                    if (hadPendingSend) {
                        runCatchingSuspend { core.cancelChat(sessionId) }
                    }
                    val aborted = core.abortOptimisticTurn(sessionId)
                    for (patch in aborted) applyPatchInternal(patch, fromServer = false)
                    turnPhase = TurnPhase.IDLE
                } else {
                    val cancelDeferred = async { runCatchingSuspend { core.cancelChat(sessionId) } }
                    if (previousJob?.isActive == true) {
                        withTimeoutOrNull(STEER_SETTLE_TIMEOUT_MS) {
                            previousJob.join()
                        }
                    }
                    cancelDeferred.await()
                    yield()
                    core.stopSessionStream()
                    previousJob?.cancel()
                }
                if (myGen != turnGeneration || _chat.value.sessionId != sessionId) return@launch
                turnPhase = nextPhase
                optimisticPreviewUris = pending.map { it.uri.toString() }
                val optimisticPatches = core.beginOptimisticTurn(sessionId, runId, prompt, optimisticAttachments)
                for (patch in optimisticPatches) applyPatchInternal(patch, fromServer = false)
                publishNow()
            }

            var firstFrameMarked = false
            val uploaded = if (pending.isEmpty()) {
                emptyList()
            } else {
                runCatchingSuspend { uploadAttachments(pending) }
                    .getOrElse { error ->
                        if (myGen == turnGeneration && _chat.value.sessionId == sessionId) {
                            val aborted = core.abortOptimisticTurn(sessionId)
                            turnPhase = TurnPhase.IDLE
                            for (patch in aborted) applyPatchInternal(patch, fromServer = false)
                            _attachments.value = pending
                            publishNow()
                            reportError(error)
                        }
                        return@launch
                    }
            }

            if (myGen != turnGeneration || _chat.value.sessionId != sessionId) return@launch
            turnPhase = TurnPhase.SENDING

            val result = runCatchingSuspend {
                core.sendChat(
                    sessionId = sessionId,
                    prompt = prompt,
                    model = model.id,
                    workspace = workspaceUri,
                    attachments = uploaded,
                    thinkingEffort = modelState.thinkingEffort,
                    idempotencyKey = idempotencyKey,
                    onPatch = { patch ->
                        if (myGen == turnGeneration) {
                            if (!firstFrameMarked) {
                                firstFrameMarked = true
                                onFirstFrame(sessionId, workspaceUri)
                            }
                            onCorePatch(sessionId, patch)
                        }
                    },
                    onError = { msg ->
                        if (myGen == turnGeneration) {
                            onStreamError(sessionId, msg)
                        }
                    }
                )
            }
            if (myGen != turnGeneration || _chat.value.sessionId != sessionId) return@launch
            if (result.isFailure) {
                val err = result.exceptionOrNull()
                if (turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING) {
                    turnPhase = TurnPhase.IDLE
                    val aborted = core.abortOptimisticTurn(sessionId)
                    for (patch in aborted) applyPatchInternal(patch, fromServer = false)
                    _attachments.value = pending
                    publishNow()
                } else {
                    turnPhase = TurnPhase.IDLE
                    activeTurn = activeTurn?.let { turn ->
                        turn.copy(message = turn.message.copy(streaming = false))
                    }
                    publishNow()
                }
                err?.let(reportError)
            } else if (turnPhase != TurnPhase.IDLE && activeTurn?.message?.streaming != true) {
                turnPhase = TurnPhase.IDLE
                publishNow()
            }
            sessionsVm.markIdle(sessionId)
            onRefreshBudget()
        }
        return true
    }

    fun stop() {
        val id = _chat.value.sessionId
        val cancelGen = turnGeneration
        if (turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING) {
            val wasSending = turnPhase == TurnPhase.SENDING
            turnGeneration += 1
            turnPhase = TurnPhase.IDLE
            core.stopSessionStream()
            streamJob?.cancel()
            val aborted = core.abortOptimisticTurn(id)
            for (patch in aborted) applyPatchInternal(patch, fromServer = false)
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
                core.stopSessionStream()
                streamJob?.cancel()
                turnPhase = TurnPhase.IDLE
                activeTurnCancelled = true
                activeTurn = activeTurn?.let { turn ->
                    turn.copy(message = turn.message.copy(streaming = false))
                }
                publishNow()
                sessionsVm.markIdle(id)
            }
        }
    }

    fun handleSessionChanged(event: UserEvent.SessionChanged) {
        val ui = _chat.value
        if (event.sessionId == ui.sessionId && streamJob?.isActive != true && !ui.loading) {
            if (event.running || event.lastSeq > lastSeq) {
                followCurrentSession(event.sessionId)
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
        core.stopSessionStream()
        stopTracking()
    }

    private fun describe(uri: Uri, activeLimits: ClientLimits): PendingAttachment? = runCatching {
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

    private suspend fun uploadAttachments(items: List<PendingAttachment>): List<BlobRef> {
        if (items.isEmpty()) return emptyList()
        val activeLimits = limits ?: throw ApiError(-1, "Attachment limits are not loaded yet.")
        return withContext(Dispatchers.IO) {
            uploadDir.mkdirs()
            var totalBytes = 0L
            val out = ArrayList<BlobRef>(items.size)
            val buffer = ByteArray(64 * 1024)
            for (item in items) {
                val tempFile = File(uploadDir, "up-${UUID.randomUUID()}.bin")
                try {
                    val input = resolver.openInputStream(item.uri)
                        ?: throw ApiError(-1, "Unable to read ${item.name}.")
                    var fileBytes = 0L
                    input.use { src ->
                        tempFile.outputStream().use { dst ->
                            while (true) {
                                val read = src.read(buffer)
                                if (read <= 0) break
                                fileBytes += read
                                if (fileBytes.toULong() > activeLimits.maxAttachmentFileBytes) {
                                    throw ApiError(413, "${item.name} exceeds the file size limit.")
                                }
                                totalBytes += read
                                if (totalBytes.toULong() > activeLimits.maxAttachmentTotalBytes) {
                                    throw ApiError(413, "Attachments exceed the total size limit.")
                                }
                                dst.write(buffer, 0, read)
                            }
                        }
                    }
                    val ext = item.name.substringAfterLast('.', "").lowercase()
                    val mimeType = resolver.getType(item.uri)?.takeIf { it.isNotBlank() }
                        ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                        ?: "application/octet-stream"
                    val ref = core.uploadBlobFile(tempFile.absolutePath, mimeType, item.name)
                    artifactLoader.cacheBlobFromFile(ref.blobId, tempFile)
                    out += ref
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
            val result = runCatchingSuspend {
                core.followSession(
                    sessionId = sessionId,
                    onPatch = { patch -> onCorePatch(sessionId, patch) },
                    onError = { msg -> onStreamError(sessionId, msg) }
                )
            }
            if (result.isFailure) {
                result.exceptionOrNull()?.let(reportError)
            }
            sessionsVm.markIdle(sessionId)
            onRefreshBudget()
        }
    }

    private fun onCorePatch(sessionId: String, patch: SessionPatch) {
        scope.launch {
            if (_chat.value.sessionId != sessionId) return@launch
            applyPatchInternal(patch, fromServer = true)
            if (patch is SessionPatch.TurnCommitted || patch is SessionPatch.SessionReset) {
                sessionsVm.scheduleRefreshSessions()
                publishNow()
            } else {
                publishSoon()
            }
        }
    }

    private fun applyPatchInternal(patch: SessionPatch, fromServer: Boolean) {
        when (patch) {
            is SessionPatch.SessionReset -> {
                committedMessages.clear()
                committedRowPrefixes.clear()
                committedMessages.addAll(patch.messages)
                committedRows = committedMessages.flatMap { rowsOf(it) }
                optimisticUser = null
                optimisticPreviewUris = emptyList()
                activeTurn = patch.activeTurn
                activeTurnCancelled = false
                turnPhase = if (patch.activeTurn?.message?.streaming == true) TurnPhase.STREAMING else TurnPhase.IDLE
                lastSeq = patch.lastSeq
                earliestSeq = patch.earliestSeq
                hasMore = patch.hasMore
                if (!fromServer) {
                    sessionUsage = SessionTokenUsage.ZERO
                } else if (patch.usage != null) {
                    sessionUsage = SessionTokenUsage.from(patch.usage)
                }
            }
            is SessionPatch.HistoryPrepended -> {
                if (patch.messages.isNotEmpty()) {
                    val existingIds = committedMessages.mapTo(HashSet()) { it.id }
                    val fresh = patch.messages.filter { existingIds.add(it.id) }
                    if (fresh.isNotEmpty()) {
                        committedMessages.addAll(0, fresh)
                        committedRows = fresh.flatMap { rowsOf(it) } + committedRows
                    }
                }
                hasMore = patch.hasMore
                earliestSeq = patch.earliestSeq
            }
            is SessionPatch.OptimisticUserSet -> {
                optimisticUser = patch.message
                if (patch.message == null) optimisticPreviewUris = emptyList()
            }
            is SessionPatch.ActiveTurnUpdated -> {
                if (fromServer) {
                    turnPhase = TurnPhase.STREAMING
                }
                activeTurnCancelled = false
                activeTurn = patch.turn
                patch.turn.usage?.let { sessionUsage = SessionTokenUsage.from(it) }
            }
            is SessionPatch.TurnCommitted -> {
                turnPhase = if (patch.stillStreaming) TurnPhase.STREAMING else TurnPhase.IDLE
                if (patch.messages.isNotEmpty()) {
                    val liveUserPrefix = optimisticUser?.id
                    val liveAssistantPrefix = if (!patch.stillStreaming) activeTurn?.message?.id else null
                    val existingIds = committedMessages.mapTo(HashSet()) { it.id }
                    val fresh = patch.messages.filter { existingIds.add(it.id) }
                    if (fresh.isNotEmpty()) {
                        val targetUserId = fresh.lastOrNull { it.role == MessageRole.USER }?.id
                        val targetAssistantId = fresh.lastOrNull { it.role == MessageRole.ASSISTANT }?.id
                        val mappedRows = fresh.flatMap { msg ->
                            val prefix = when {
                                msg.id == targetUserId && liveUserPrefix != null -> {
                                    committedRowPrefixes[msg.id] = liveUserPrefix
                                    liveUserPrefix
                                }
                                msg.id == targetAssistantId && liveAssistantPrefix != null -> {
                                    committedRowPrefixes[msg.id] = liveAssistantPrefix
                                    liveAssistantPrefix
                                }
                                else -> committedRowPrefixes[msg.id] ?: msg.id
                            }
                            rowsOf(msg, rowPrefix = prefix)
                        }
                        committedMessages.addAll(fresh)
                        committedRows = committedRows + mappedRows
                    }
                }
                lastSeq = maxOf(lastSeq, patch.lastSeq)
                patch.usage?.let { sessionUsage = SessionTokenUsage.from(it) }
                if (!patch.stillStreaming || patch.messages.any { it.role == MessageRole.USER }) {
                    optimisticUser = null
                    optimisticPreviewUris = emptyList()
                }
                if (!patch.stillStreaming) {
                    activeTurn = null
                    activeTurnCancelled = false
                }
            }
            is SessionPatch.FileInvalidated -> onFileWritten(patch.path)
            is SessionPatch.SessionError -> {
                onStreamError(_chat.value.sessionId, patch.message)
                activeTurn?.let { turn ->
                    if (turn.message.error == null) {
                        activeTurn = turn.copy(message = turn.message.copy(error = patch.message))
                    }
                }
            }
        }
    }

    private fun onStreamError(sessionId: String, message: String) {
        emitNotice(message)
        scope.launch {
            if (_chat.value.sessionId != sessionId) return@launch
            turnPhase = TurnPhase.IDLE
            activeTurn = activeTurn?.let { turn ->
                turn.copy(message = turn.message.copy(streaming = false))
            }
            publishNow()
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
        val currentTurn = activeTurn
        val isPendingLocal = turnPhase == TurnPhase.UPLOADING || turnPhase == TurnPhase.SENDING
        val rows = buildList(committedRows.size + 8) {
            if (hasMore) add(EarlierRow(loadingEarlier, earlierFailed))
            addAll(committedRows)
            optimisticUser?.let { addAll(rowsOf(it, previewUris = optimisticPreviewUris)) }
            when {
                currentTurn != null -> addAll(rowsOf(currentTurn.message, cancelled = activeTurnCancelled))
                isPendingLocal -> addAll(
                    rowsOf(
                        ChatMessageView(
                            id = "pending-assistant",
                            role = MessageRole.ASSISTANT,
                            text = null,
                            items = emptyList(),
                            attachments = emptyList(),
                            streaming = true,
                            error = null,
                            notice = null
                        )
                    )
                )
            }
        }
        val isStreaming = (currentTurn?.message?.streaming == true) || isPendingLocal
        val hasUser = optimisticUser != null || committedMessages.any { it.role == MessageRole.USER }
        val usage = currentTurn?.usage?.let(SessionTokenUsage::from) ?: sessionUsage
        _chat.update {
            it.copy(
                rows = rows,
                streaming = isStreaming,
                projectLocked = hasUser,
                usage = usage
            )
        }
    }

    private fun resolveThinkingEffort(model: ModelInfo, preferred: String?): String {
        if (model.thinkingEfforts.isEmpty()) return "low"
        if (!preferred.isNullOrBlank()) {
            model.thinkingEfforts.firstOrNull { it.equals(preferred, ignoreCase = true) }?.let { return it }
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
