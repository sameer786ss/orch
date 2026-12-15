package com.orch.app.ui

import com.orch.app.chat.ChatRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.QueuedRow
import com.orch.app.chat.rowsOf
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.ChatItem
import com.orch.app.protocol.ChatMessage
import com.orch.app.protocol.MastraDBMessage
import com.orch.app.protocol.MastraMessagePart
import com.orch.app.protocol.MastraMessagesPage
import com.orch.app.protocol.MastraTaskItem
import com.orch.app.protocol.MastraTokenUsagePayload
import com.orch.app.protocol.MastraUpdateEventPayload
import com.orch.app.protocol.MessageAttachment
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.PendingApprovalItem
import com.orch.app.protocol.PendingSuspensionItem
import com.orch.app.protocol.ToolCallStatus
import com.orch.app.protocol.bool
import com.orch.app.protocol.inferToolDisplay
import com.orch.app.protocol.model.AgentMode
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.Project
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.parseIsoMillis
import com.orch.app.protocol.str
import io.sentry.SentryLevel
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlin.math.roundToInt

const val DEFAULT_WORKSPACE_NAME = "General"

val ModelOption.defaultThinkingEffort: ThinkingLevel
    get() = thinkingLevels.firstOrNull { it == OrchConstants.DEFAULT_THINKING_LEVEL }
        ?: thinkingLevels.firstOrNull()
        ?: OrchConstants.DEFAULT_THINKING_LEVEL

fun resolveThinkingEffort(model: ModelOption, preferred: ThinkingLevel?): ThinkingLevel {
    if (model.thinkingLevels.isEmpty()) return OrchConstants.DEFAULT_THINKING_LEVEL
    if (preferred != null && preferred in model.thinkingLevels) return preferred
    return model.defaultThinkingEffort
}

data class ModelUi(
    val models: List<ModelOption> = emptyList(),
    val selectedModelId: String = "",
    val thinkingEffort: ThinkingLevel = OrchConstants.DEFAULT_THINKING_LEVEL
)

data class SessionTokenUsage(
    val contextTokens: Long = 0L,
    val inputTokens: Long = 0L,
    val outputTokens: Long = 0L,
    val cachedTokens: Long = 0L,
    val reasoningTokens: Long = 0L
) {
    val cacheHitPercent: Int?
        get() = if (contextTokens > 0L && cachedTokens > 0L) {
            ((cachedTokens * 100.0) / contextTokens.toDouble()).roundToInt()
        } else {
            null
        }

    companion object {
        val ZERO = SessionTokenUsage()

        fun from(usage: MastraTokenUsagePayload): SessionTokenUsage {
            val inp = if (usage.promptTokens > 0L) usage.promptTokens else usage.input
            val out = if (usage.completionTokens > 0L) usage.completionTokens else usage.output
            val cached = usage.cachedInputTokens ?: usage.cacheRead ?: 0L
            val ctx = usage.contextTokens ?: usage.totalTokens ?: (inp + out)
            return SessionTokenUsage(
                contextTokens = ctx,
                inputTokens = inp,
                outputTokens = out,
                cachedTokens = cached,
                reasoningTokens = usage.reasoningTokens ?: 0L,
            )
        }
    }
}

data class ChatUi(
    val sessionId: String,
    val rows: List<ChatRow> = emptyList(),
    val streaming: Boolean = false,
    val loading: Boolean = false,
    val loadFailed: Boolean = false,
    val project: Project? = null,
    val projectLocked: Boolean = false,
    val modeId: AgentMode = AgentMode.BUILD,
    val pendingApprovals: List<PendingApprovalItem> = emptyList(),
    val pendingSuspensions: List<PendingSuspensionItem> = emptyList(),
    val tasks: List<MastraTaskItem> = emptyList(),
    val usage: SessionTokenUsage = SessionTokenUsage.ZERO
) {
    val contextTokens: Long get() = usage.contextTokens
    val canSend: Boolean get() = !loadFailed
    val workspaceUri: String get() = project?.workspaceUri ?: OrchConstants.CLOUD_SCRATCH_WORKSPACE
    val workspaceName: String get() = project?.name ?: DEFAULT_WORKSPACE_NAME
}

internal enum class TurnPhase {
    IDLE,
    UPLOADING,
    SENDING,
    STREAMING
}

internal enum class PublishUrgency {
    NONE,
    SOON,
    NOW
}

private val FILE_WRITE_TOOL_NAMES = setOf(
    "mastra_workspace_write_file",
    "mastra_workspace_edit_file",
    "mastra_workspace_apply_patch",
    "mastra_workspace_ast_edit",
    "mastra_workspace_delete",
)

private fun stringifyResult(el: JsonElement?): String? = when (el) {
    null -> null
    is JsonPrimitive -> el.contentOrNull
    else -> el.toString()
}

private fun MastraMessagePart.toAttachment(index: Int): MessageAttachment? {
    if (type != "file") return null
    val mime = mediaType ?: mimeType ?: "application/octet-stream"
    val isImg = mime.startsWith("image/")
    val src = data?.let { d ->
        when {
            d.startsWith("data:") || d.startsWith("http") || d.startsWith("content:") -> d
            else -> "data:$mime;base64,$d"
        }
    }
    return MessageAttachment(
        name = filename ?: "Attachment ${index + 1}",
        mime = mime,
        isImage = isImg,
        dataUri = src,
    )
}

internal data class QueuedFollowUp(
    val id: String,
    val text: String,
    val sending: Boolean = true,
)

private enum class NormalizedMastraRole {
    USER,
    ASSISTANT,
    IGNORE,
}

private val INTERNAL_SIGNAL_TYPES = setOf(
    "reactive",
    "state",
    "notification",
    "system",
    "reminder",
    "task",
    "working_memory",
    "working-memory",
    "observational_memory",
    "observational-memory",
)

private val INTERNAL_SIGNAL_TAGS = setOf(
    "system-reminder",
    "current-task-list",
    "working-memory",
    "working_memory",
    "observations",
    "om-observations",
    "state",
    "notification",
)

private val INTERNAL_XML_PREFIX = Regex(
    "^<(?:system-reminder|current-task-list|working[-_]memory|observations|om-observations|state|notification)(?:\\s|>|$)",
    RegexOption.IGNORE_CASE,
)

private val USER_XML_ENVELOPE = Regex(
    "^<user(?:\\s[^>]*)?>([\\s\\S]*?)</user>$",
    RegexOption.IGNORE_CASE,
)

private fun JsonObject.lowerStr(key: String): String? =
    str(key)?.trim()?.lowercase()?.takeIf { it.isNotEmpty() }

private fun MastraDBMessage.metadataScopes(): List<JsonObject> {
    val meta = content.metadata ?: return emptyList()
    return buildList {
        add(meta)
        (meta["signal"] as? JsonObject)?.let(::add)
        (meta["mastra"] as? JsonObject)?.let(::add)
    }
}

private fun MastraDBMessage.hasInternalSignalMetadata(): Boolean {
    if (type?.trim()?.lowercase() in INTERNAL_SIGNAL_TYPES) return true
    for (scope in metadataScopes()) {
        if (!scope.str("stateId").isNullOrBlank()) return true
        val mode = scope.lowerStr("mode")
        if (mode == "snapshot" || mode == "delta") return true
        if (scope.lowerStr("type") in INTERNAL_SIGNAL_TYPES) return true
        if (scope.lowerStr("signalType") in INTERNAL_SIGNAL_TYPES) return true
        if (scope.lowerStr("kind") in INTERNAL_SIGNAL_TYPES) return true
        if (scope.lowerStr("source") in INTERNAL_SIGNAL_TYPES) return true
        if (scope.lowerStr("tagName") in INTERNAL_SIGNAL_TAGS) return true
    }
    return false
}

private fun MastraDBMessage.hasExplicitUserSignalMetadata(): Boolean {
    for (scope in metadataScopes()) {
        if (scope.lowerStr("tagName") == "user") return true
        if (scope.lowerStr("type") == "user") return true
        if (scope.lowerStr("signalType") == "user") return true
        if (scope.lowerStr("kind") == "user") return true
    }
    return false
}

private fun MastraDBMessage.extractRawText(): String {
    val fromParts = content.parts
        .filter { it.type == "text" }
        .mapNotNull { it.text }
        .joinToString("\n")
        .trim()
    if (fromParts.isNotEmpty()) return fromParts
    return content.content?.trim().orEmpty()
}

private fun unwrapSignalUserText(raw: String): String {
    val trimmed = raw.trim()
    val match = USER_XML_ENVELOPE.matchEntire(trimmed) ?: return raw
    val inner = match.groupValues[1]
    return if ("</user>" !in inner) inner.trim() else raw
}

private fun MastraDBMessage.classifyRole(): NormalizedMastraRole {
    return when (role.trim().lowercase()) {
        "assistant" -> NormalizedMastraRole.ASSISTANT
        "user" -> {
            if (hasInternalSignalMetadata()) return NormalizedMastraRole.IGNORE
            val rawText = extractRawText()
            if (rawText.isNotEmpty() && INTERNAL_XML_PREFIX.containsMatchIn(rawText)) {
                return NormalizedMastraRole.IGNORE
            }
            NormalizedMastraRole.USER
        }
        "signal" -> {
            if (hasInternalSignalMetadata()) return NormalizedMastraRole.IGNORE
            val rawText = extractRawText()
            if (rawText.isNotEmpty() && INTERNAL_XML_PREFIX.containsMatchIn(rawText)) {
                return NormalizedMastraRole.IGNORE
            }
            if (hasExplicitUserSignalMetadata()) return NormalizedMastraRole.USER
            if (rawText.isNotEmpty() && USER_XML_ENVELOPE.matches(rawText)) return NormalizedMastraRole.USER
            if (rawText.isNotEmpty() || content.parts.any { it.type == "file" }) {
                NormalizedMastraRole.USER
            } else {
                NormalizedMastraRole.IGNORE
            }
        }
        else -> NormalizedMastraRole.IGNORE
    }
}

fun MastraDBMessage.toChatMessage(
    streaming: Boolean = false,
    liveOutputs: Map<String, String> = emptyMap(),
    notice: String? = null,
    error: String? = null,
    stopped: Boolean = false,
): ChatMessage? {
    val normalizedRole = classifyRole()
    if (normalizedRole == NormalizedMastraRole.IGNORE) return null
    val ts = parseIsoMillis(createdAt)
    val parts = content.parts

    if (normalizedRole == NormalizedMastraRole.USER) {
        val rawText = extractRawText()
        val text = if (rawText.isNotEmpty()) unwrapSignalUserText(rawText).ifBlank { null } else null
        val attachments = parts.mapIndexedNotNull { idx, p -> p.toAttachment(idx) }
        return ChatMessage(
            id = id,
            isUser = true,
            tsMillis = ts,
            text = text,
            attachments = attachments,
        )
    }

    val effectiveParts = if (parts.isEmpty() && !content.content.isNullOrBlank()) {
        listOf(MastraMessagePart(type = "text", text = content.content))
    } else {
        parts
    }

    val items = ArrayList<ChatItem>()
    var hasWork = false
    var workIndex = 0
    var extractedError = error

    fun ensureWork() {
        if (!hasWork) {
            hasWork = true
            items += ChatItem.Work(id = "$id:w:${workIndex++}", active = streaming, stopped = stopped)
        }
    }

    effectiveParts.forEachIndexed { idx, part ->
        when (part.type) {
            "reasoning" -> {
                val txt = part.reasoning.orEmpty()
                if (txt.isNotBlank() || streaming) {
                    ensureWork()
                    items += ChatItem.Reasoning(
                        id = "$id:r:$idx",
                        text = txt,
                        active = streaming && idx == effectiveParts.lastIndex,
                    )
                }
            }
            "tool-invocation" -> {
                val inv = part.toolInvocation ?: return@forEachIndexed
                ensureWork()
                val status = when {
                    inv.state == "output-error" || inv.isError == true -> ToolCallStatus.ERROR
                    inv.state == "result" || inv.state == "output-denied" -> ToolCallStatus.COMPLETED
                    else -> ToolCallStatus.RUNNING
                }
                val live = liveOutputs[inv.toolCallId]
                val output = live ?: inv.errorText ?: stringifyResult(inv.result)
                items += ChatItem.ToolCall(
                    id = inv.toolCallId,
                    name = inv.toolName,
                    status = status,
                    display = inferToolDisplay(inv.toolName, inv.args),
                    output = output,
                )
            }
            "text" -> {
                val txt = part.text.orEmpty()
                if (txt.isNotBlank()) {
                    if (hasWork) {
                        val lastW = items.indexOfLast { it is ChatItem.Work }
                        if (lastW >= 0) {
                            val w = items[lastW] as ChatItem.Work
                            items[lastW] = w.copy(active = false)
                        }
                        hasWork = false
                    }
                    items += ChatItem.Text(id = "$id:t:$idx", text = txt)
                }
            }
            "error" -> {
                extractedError = part.error?.message ?: "Agent error"
            }
        }
    }

    return ChatMessage(
        id = id,
        isUser = false,
        tsMillis = ts,
        items = items,
        streaming = streaming,
        notice = notice,
        error = extractedError,
    )
}

internal class ChatTurnBuffer(
    private val onFileWritten: (String?) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val onScheduleSessionsRefresh: () -> Unit,
) {
    val committedMessages = ArrayList<ChatMessage>()
    var committedRows: List<ChatRow> = emptyList()
    var optimisticUser: ChatMessage? = null
    var optimisticPreviewUris: List<String?> = emptyList()

    private var activeRawMessage: MastraDBMessage? = null
    private val liveToolOutputs = HashMap<String, String>()
    var activeMessage: ChatMessage? = null
    var activeTurnCancelled = false
    var activeNotice: String? = null
    var activeError: String? = null
    var queuedFollowUps: List<QueuedFollowUp> = emptyList()
    var modeId: AgentMode = AgentMode.BUILD
    var pendingApprovals: List<PendingApprovalItem> = emptyList()
    var pendingSuspensions: List<PendingSuspensionItem> = emptyList()
    var tasks: List<MastraTaskItem> = emptyList()
    var turnPhase: TurnPhase = TurnPhase.IDLE
    var nextPage: Int = 0
    var hasMore: Boolean = false
    var sessionUsage: SessionTokenUsage = SessionTokenUsage.ZERO

    var loadingEarlier = false
    var earlierFailed = false

    fun reset() {
        committedMessages.clear()
        committedRows = emptyList()
        optimisticUser = null
        optimisticPreviewUris = emptyList()
        activeRawMessage = null
        liveToolOutputs.clear()
        activeMessage = null
        activeTurnCancelled = false
        activeNotice = null
        activeError = null
        queuedFollowUps = emptyList()
        modeId = AgentMode.BUILD
        pendingApprovals = emptyList()
        pendingSuspensions = emptyList()
        turnPhase = TurnPhase.IDLE
        nextPage = 0
        hasMore = false
        sessionUsage = SessionTokenUsage.ZERO
        tasks = emptyList()
    }

    fun applyHistoryReset(page: MastraMessagesPage, isRunning: Boolean) {
        committedMessages.clear()
        val seenIds = HashSet<String>()
        val ordered = page.messages.reversed()
        for (raw in ordered) {
            val mapped = raw.toChatMessage(streaming = false) ?: continue
            if (seenIds.add(mapped.id)) {
                committedMessages += mapped
            }
        }
        committedRows = committedMessages.flatMap { rowsOf(it) }
        optimisticUser = null
        optimisticPreviewUris = emptyList()
        activeRawMessage = null
        liveToolOutputs.clear()
        activeMessage = null
        activeTurnCancelled = false
        activeNotice = null
        activeError = null
        queuedFollowUps = emptyList()
        turnPhase = if (isRunning) TurnPhase.STREAMING else TurnPhase.IDLE
        nextPage = 1
        hasMore = page.hasMore
    }

    fun prependHistory(page: MastraMessagesPage) {
        val existingIds = committedMessages.mapTo(HashSet()) { it.id }
        activeRawMessage?.id?.let { existingIds.add(it) }
        val fresh = page.messages.reversed()
            .mapNotNull { it.toChatMessage(streaming = false) }
            .filter { existingIds.add(it.id) }
        if (fresh.isNotEmpty()) {
            committedMessages.addAll(0, fresh)
            committedRows = fresh.flatMap { rowsOf(it) } + committedRows
        }
        nextPage += 1
        hasMore = page.hasMore
    }

    private fun popMatchedQueuedFollowUp(incomingText: String?) {
        if (queuedFollowUps.isEmpty()) return
        val trimmed = incomingText?.trim().orEmpty()
        var matchIdx = if (trimmed.isNotEmpty()) {
            queuedFollowUps.indexOfFirst { it.text.trim() == trimmed }
        } else {
            -1
        }
        if (matchIdx < 0) matchIdx = 0
        queuedFollowUps = queuedFollowUps.filterIndexed { idx, _ -> idx != matchIdx }
    }

    private fun upsertCommitted(chatMsg: ChatMessage) {
        val idx = committedMessages.indexOfFirst { it.id == chatMsg.id }
        if (idx >= 0) {
            committedMessages[idx] = chatMsg
            committedRows = committedMessages.flatMap { rowsOf(it) }
        } else {
            committedMessages += chatMsg
            committedRows = committedRows + rowsOf(chatMsg)
        }
    }

    fun reduceControllerEvent(ev: JsonObject): PublishUrgency {
        return when (ev.str("type")) {
            "follow_up_queued" -> {
                val sendingIdx = queuedFollowUps.indexOfFirst { it.sending }
                if (sendingIdx >= 0) {
                    queuedFollowUps = queuedFollowUps.mapIndexed { idx, item ->
                        if (idx == sendingIdx) item.copy(sending = false) else item
                    }
                    PublishUrgency.NOW
                } else {
                    PublishUrgency.NONE
                }
            }
            "agent_start" -> {
                turnPhase = TurnPhase.STREAMING
                activeTurnCancelled = false
                activeNotice = null
                activeError = null
                PublishUrgency.NOW
            }
            "agent_end" -> {
                val reason = ev.str("reason")
                val aborted = reason == "aborted"
                activeTurnCancelled = aborted
                finalizeActiveTurn(aborted, keepSuspensions = reason == "suspended")
                if (aborted) {
                    queuedFollowUps = emptyList()
                }
                onScheduleSessionsRefresh()
                PublishUrgency.NOW
            }
            "message_start" -> {
                val rawEl = ev["message"] ?: return PublishUrgency.NONE
                val msg = OrchJson.decodeFromJsonElement(MastraDBMessage.serializer(), rawEl)
                when (msg.classifyRole()) {
                    NormalizedMastraRole.IGNORE -> PublishUrgency.NONE
                    NormalizedMastraRole.USER -> {
                        if (activeRawMessage != null) {
                            finalizeActiveTurn(aborted = false, keepStreaming = true)
                        }
                        val hadOptimistic = optimisticUser != null
                        optimisticUser = null
                        optimisticPreviewUris = emptyList()
                        val chatMsg = msg.toChatMessage() ?: return PublishUrgency.NONE
                        if (!hadOptimistic) {
                            popMatchedQueuedFollowUp(chatMsg.text)
                        }
                        upsertCommitted(chatMsg)
                        onScheduleSessionsRefresh()
                        PublishUrgency.NOW
                    }
                    NormalizedMastraRole.ASSISTANT -> {
                        if (activeRawMessage != null && activeRawMessage?.id != msg.id) {
                            finalizeActiveTurn(aborted = false, keepStreaming = true)
                        }
                        turnPhase = TurnPhase.STREAMING
                        activeRawMessage = msg
                        activeMessage = msg.toChatMessage(
                            streaming = true,
                            liveOutputs = liveToolOutputs,
                            notice = activeNotice,
                            error = activeError,
                        )
                        PublishUrgency.NOW
                    }
                }
            }
            "message_update" -> {
                val msgId = ev.str("id") ?: return PublishUrgency.NONE
                val sub = ev["event"] ?: return PublishUrgency.NONE
                val payload = OrchJson.decodeFromJsonElement(MastraUpdateEventPayload.serializer(), sub)
                val target = activeRawMessage?.takeIf { it.id == msgId } ?: return PublishUrgency.NONE
                val nextParts = target.content.parts.toMutableList()
                when (payload.type) {
                    "text-delta" -> {
                        val delta = payload.delta.orEmpty()
                        val last = nextParts.lastOrNull()
                        if (last != null && last.type == "text") {
                            nextParts[nextParts.lastIndex] = last.copy(text = (last.text ?: "") + delta)
                        } else {
                            nextParts += MastraMessagePart(type = "text", text = delta)
                        }
                    }
                    "reasoning-delta" -> {
                        val idx = payload.index ?: 0
                        val delta = payload.delta.orEmpty()
                        while (nextParts.size <= idx) nextParts += MastraMessagePart(type = "reasoning", reasoning = "")
                        val cur = nextParts[idx]
                        nextParts[idx] = if (cur.type == "reasoning") {
                            cur.copy(reasoning = (cur.reasoning ?: "") + delta)
                        } else {
                            MastraMessagePart(type = "reasoning", reasoning = delta)
                        }
                    }
                    "part" -> {
                        val idx = payload.index ?: return PublishUrgency.NONE
                        val part = payload.part ?: return PublishUrgency.NONE
                        while (nextParts.size <= idx) nextParts += MastraMessagePart(type = "step-start")
                        nextParts[idx] = part
                        val inv = part.toolInvocation
                        if (inv != null &&
                            (inv.state == "result" || inv.state == "output-error") &&
                            inv.toolName in FILE_WRITE_TOOL_NAMES
                        ) {
                            onFileWritten(inv.args?.str("path"))
                        }
                    }
                }
                val updated = target.copy(content = target.content.copy(parts = nextParts))
                activeRawMessage = updated
                activeMessage = updated.toChatMessage(
                    streaming = true,
                    liveOutputs = liveToolOutputs,
                    notice = activeNotice,
                    error = activeError,
                )
                PublishUrgency.SOON
            }
            "message_end" -> {
                val msgId = ev.str("id")
                if (activeRawMessage?.id == msgId) {
                    finalizeActiveTurn(aborted = activeTurnCancelled, keepStreaming = true)
                    PublishUrgency.NOW
                } else {
                    PublishUrgency.NONE
                }
            }
            "tool_update" -> {
                val callId = ev.str("toolCallId") ?: return PublishUrgency.NONE
                val partial = stringifyResult(ev["partialResult"]) ?: return PublishUrgency.NONE
                liveToolOutputs[callId] = partial
                activeRawMessage?.let {
                    activeMessage = it.toChatMessage(true, liveToolOutputs, activeNotice, activeError)
                }
                PublishUrgency.SOON
            }
            "shell_output" -> {
                val callId = ev.str("toolCallId") ?: return PublishUrgency.NONE
                val chunk = ev.str("output") ?: return PublishUrgency.NONE
                liveToolOutputs[callId] = "${liveToolOutputs[callId].orEmpty()}$chunk"
                activeRawMessage?.let {
                    activeMessage = it.toChatMessage(true, liveToolOutputs, activeNotice, activeError)
                }
                PublishUrgency.SOON
            }
            "tool_end" -> {
                val callId = ev.str("toolCallId") ?: return PublishUrgency.NONE
                liveToolOutputs.remove(callId)
                pendingApprovals = pendingApprovals.filterNot { it.toolCallId == callId }
                pendingSuspensions = pendingSuspensions.filterNot { it.toolCallId == callId }
                PublishUrgency.NOW
            }
            "tool_approval_required" -> {
                val callId = ev.str("toolCallId") ?: return PublishUrgency.NONE
                val toolName = ev.str("toolName") ?: return PublishUrgency.NONE
                val args = ev["args"] as? JsonObject
                if (pendingApprovals.none { it.toolCallId == callId }) {
                    pendingApprovals = pendingApprovals + PendingApprovalItem(callId, toolName, args)
                }
                PublishUrgency.NOW
            }
            "tool_suspended" -> {
                val callId = ev.str("toolCallId") ?: return PublishUrgency.NONE
                val toolName = ev.str("toolName") ?: return PublishUrgency.NONE
                val suspendPayload = ev["suspendPayload"]
                if (pendingSuspensions.none { it.toolCallId == callId }) {
                    pendingSuspensions = pendingSuspensions + PendingSuspensionItem(callId, toolName, suspendPayload)
                }
                PublishUrgency.NOW
            }
            "tool_suspension_cancelled" -> {
                val callId = ev.str("toolCallId") ?: return PublishUrgency.NONE
                pendingSuspensions = pendingSuspensions.filterNot { it.toolCallId == callId }
                PublishUrgency.NOW
            }
            "mode_changed" -> {
                modeId = if (ev.str("modeId") == "plan") AgentMode.PLAN else AgentMode.BUILD
                PublishUrgency.NOW
            }
            "task_updated" -> {
                val listEl = ev["tasks"]
                tasks = if (listEl != null) {
                    runCatching {
                        OrchJson.decodeFromJsonElement(ListSerializer(MastraTaskItem.serializer()), listEl)
                    }.getOrDefault(emptyList())
                } else {
                    emptyList()
                }
                PublishUrgency.NOW
            }
            "usage_update" -> {
                val uEl = ev["total"] ?: ev["usage"] ?: return PublishUrgency.NONE
                val u = OrchJson.decodeFromJsonElement(MastraTokenUsagePayload.serializer(), uEl)
                sessionUsage = SessionTokenUsage.from(u)
                PublishUrgency.SOON
            }
            "thread_title_updated", "om_thread_title_updated" -> {
                onScheduleSessionsRefresh()
                PublishUrgency.NONE
            }
            "info" -> {
                val msg = ev.str("message")
                activeNotice = msg
                if (!msg.isNullOrBlank()) emitNotice(msg)
                PublishUrgency.NOW
            }
            "error" -> {
                val errObj = ev["error"] as? JsonObject
                val msg = errObj?.str("message") ?: ev.str("message") ?: "Execution failed"
                OrchSentry.captureMessage(
                    message = msg,
                    area = "chat",
                    action = "turn_error",
                    level = SentryLevel.ERROR,
                )
                activeError = msg
                activeRawMessage?.let {
                    activeMessage = it.toChatMessage(true, liveToolOutputs, activeNotice, activeError)
                }
                PublishUrgency.NOW
            }
            else -> PublishUrgency.NONE
        }
    }

    fun finalizeActiveTurn(
        aborted: Boolean,
        keepSuspensions: Boolean = false,
        keepStreaming: Boolean = false,
    ) {
        val raw = activeRawMessage
        val msg = raw?.toChatMessage(
            streaming = false,
            liveOutputs = emptyMap(),
            notice = activeNotice,
            error = activeError,
            stopped = aborted,
        ) ?: activeMessage?.copy(streaming = false)

        if (msg != null) {
            val idx = committedMessages.indexOfFirst { it.id == msg.id }
            if (idx >= 0) committedMessages[idx] = msg else committedMessages += msg
            committedRows = committedMessages.flatMap { rowsOf(it) }
        }
        activeRawMessage = null
        activeMessage = null
        liveToolOutputs.clear()
        pendingApprovals = emptyList()
        if (!keepSuspensions) {
            pendingSuspensions = emptyList()
        }
        if (!keepStreaming) {
            turnPhase = TurnPhase.IDLE
        }
    }

    fun buildChatSnapshot(previous: ChatUi): ChatUi {
        val optimistic = optimisticUser
        val active = activeMessage
        val combined = ArrayList<ChatRow>(
            committedRows.size + (if (hasMore) 1 else 0) + (if (optimistic != null) 1 else 0) + queuedFollowUps.size + 4
        )
        if (hasMore) {
            combined += EarlierRow(loading = loadingEarlier, failed = earlierFailed)
        }
        combined.addAll(committedRows)
        if (optimistic != null) {
            combined += rowsOf(optimistic, previewUris = optimisticPreviewUris, rowPrefix = "opt:${optimistic.id}")
        }
        if (active != null && committedMessages.none { it.id == active.id }) {
            combined += rowsOf(active, cancelled = activeTurnCancelled, rowPrefix = active.id)
        }
        queuedFollowUps.forEachIndexed { idx, item ->
            val label = when {
                queuedFollowUps.size > 1 && item.sending -> "Sending #${idx + 1}…"
                queuedFollowUps.size > 1 -> "Queued #${idx + 1}"
                item.sending -> "Sending…"
                else -> "Queued"
            }
            combined += QueuedRow(key = "q:${item.id}", text = item.text, label = label)
        }
        return previous.copy(
            rows = combined,
            streaming = turnPhase != TurnPhase.IDLE,
            modeId = modeId,
            pendingApprovals = pendingApprovals,
            pendingSuspensions = pendingSuspensions,
            tasks = tasks,
            usage = sessionUsage,
            projectLocked = previous.projectLocked || committedMessages.isNotEmpty() || optimistic != null || active != null,
        )
    }
}
