package com.orch.app.ui

import com.orch.app.chat.ChatRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.QueuedRow
import com.orch.app.chat.rowsOf
import com.orch.app.data.ArtifactLoader
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.ChatMessageViewDto
import com.orch.app.protocol.ItemDeltaType
import com.orch.app.protocol.MessageItemView
import com.orch.app.protocol.MessageRole
import com.orch.app.protocol.ModelOptionDto
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.ProjectDto
import com.orch.app.protocol.SessionHistoryResponseDto
import com.orch.app.protocol.SessionSummaryDto
import com.orch.app.protocol.ThinkingLevel
import com.orch.app.protocol.TurnUsageDto
import com.orch.app.protocol.UiStreamEvent
import io.sentry.SentryLevel
import kotlin.math.roundToInt

const val DEFAULT_WORKSPACE_NAME = "General"

val ModelOptionDto.defaultThinkingEffort: ThinkingLevel
    get() = thinkingLevels.firstOrNull { it == OrchConstants.DEFAULT_THINKING_LEVEL }
        ?: thinkingLevels.firstOrNull()
        ?: OrchConstants.DEFAULT_THINKING_LEVEL

fun resolveThinkingEffort(model: ModelOptionDto, preferred: ThinkingLevel?): ThinkingLevel {
    if (model.thinkingLevels.isEmpty()) return OrchConstants.DEFAULT_THINKING_LEVEL
    if (preferred != null && preferred in model.thinkingLevels) return preferred
    return model.defaultThinkingEffort
}

data class ModelUi(
    val models: List<ModelOptionDto> = emptyList(),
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

        fun from(usage: TurnUsageDto): SessionTokenUsage = SessionTokenUsage(
            contextTokens = usage.contextTokens,
            inputTokens = usage.inputTokens,
            outputTokens = usage.outputTokens,
            cachedTokens = usage.cachedTokens,
            reasoningTokens = usage.reasoningTokens
        )

        fun from(summary: SessionSummaryDto): SessionTokenUsage = SessionTokenUsage(
            contextTokens = summary.latestContextTokens,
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

internal class ChatTurnBuffer(
    private val artifactLoader: ArtifactLoader,
    private val onFileWritten: (String?) -> Unit,
    private val emitNotice: (String) -> Unit,
    private val onScheduleSessionsRefresh: () -> Unit,
) {
    val committedMessages = ArrayList<ChatMessageViewDto>()
    var committedRows: List<ChatRow> = emptyList()
    var optimisticUser: ChatMessageViewDto? = null
    var optimisticPreviewUris: List<String?> = emptyList()

    var activeMessage: ChatMessageViewDto? = null
    var activeTurnUsage: TurnUsageDto? = null
    var activeTurnCancelled = false
    var queuedSteers: List<String> = emptyList()
    var turnPhase: TurnPhase = TurnPhase.IDLE
    var nextBefore: Long? = null
    var hasMore: Boolean = false
    var sessionUsage: SessionTokenUsage = SessionTokenUsage.ZERO

    var loadingEarlier = false
    var earlierFailed = false

    fun reset() {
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

    fun applyHistoryReset(hist: SessionHistoryResponseDto) {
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

    fun prependHistory(hist: SessionHistoryResponseDto) {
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

    fun commitOptimisticUserIfPresent() {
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
            role = MessageRole.ASSISTANT,
            ts = System.currentTimeMillis(),
            streaming = true
        )
        activeMessage = created
        return created
    }

    fun reduce(ev: UiStreamEvent): PublishUrgency = when (ev) {
        is UiStreamEvent.TurnSync -> {
            artifactLoader.putDiffs(ev.diffs)
            val incoming = ev.messages
            if (incoming.isNotEmpty()) {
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
                if (pending != null && incoming.takeLast(2).any { it.role == MessageRole.USER && (it.text ?: "") == (pending.text ?: "") }) {
                    optimisticUser = null
                    optimisticPreviewUris = emptyList()
                }
            }
            activeMessage = ev.activeTurn
            queuedSteers = ev.steering
            turnPhase = if (ev.isRunning) TurnPhase.STREAMING else TurnPhase.IDLE
            PublishUrgency.NOW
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
                role = MessageRole.ASSISTANT,
                ts = ev.ts,
                items = listOf(MessageItemView.Work(id = ev.workId, active = true, stopped = false)),
                streaming = true
            )
            PublishUrgency.NOW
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
            PublishUrgency.NOW
        }

        is UiStreamEvent.QueueUpdated -> {
            queuedSteers = ev.steering
            PublishUrgency.NOW
        }

        is UiStreamEvent.ItemDelta -> {
            turnPhase = TurnPhase.STREAMING
            val base = ensureActiveMessage()
            val nextItems = base.items.mapTo(ArrayList(base.items.size + 1)) { item ->
                if (ev.itemType == ItemDeltaType.TEXT) {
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
                    is MessageItemView.Reasoning -> ev.itemType == ItemDeltaType.REASONING && item.id == ev.itemId
                    is MessageItemView.Text -> ev.itemType == ItemDeltaType.TEXT && item.id == ev.itemId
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
                nextItems += when (ev.itemType) {
                    ItemDeltaType.REASONING -> MessageItemView.Reasoning(id = ev.itemId, text = ev.delta, active = true)
                    ItemDeltaType.TEXT -> MessageItemView.Text(id = ev.itemId, text = ev.delta)
                }
            }
            activeMessage = base.copy(items = nextItems)
            PublishUrgency.SOON
        }

        is UiStreamEvent.ItemUpsert -> {
            turnPhase = TurnPhase.STREAMING
            val base = ensureActiveMessage()
            val nextItems = base.items.toMutableList()
            if (ev.workActive == true && nextItems.none { it is MessageItemView.Work && it.active }) {
                nextItems += MessageItemView.Work(id = "work-${nextItems.size}", active = true, stopped = false)
            }
            val idx = nextItems.indexOfFirst { it.id == ev.item.id }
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
            PublishUrgency.SOON
        }

        is UiStreamEvent.DiffReady -> {
            artifactLoader.putDiff(ev.toolCallId, ev.diff)
            PublishUrgency.NONE
        }

        is UiStreamEvent.FileWritten -> {
            onFileWritten(ev.path)
            PublishUrgency.NONE
        }

        is UiStreamEvent.UsageUpdated -> {
            activeTurnUsage = ev.usage
            sessionUsage = SessionTokenUsage.from(ev.usage)
            PublishUrgency.SOON
        }

        is UiStreamEvent.TurnNotice -> {
            activeMessage = ensureActiveMessage().copy(notice = ev.notice)
            PublishUrgency.SOON
        }

        is UiStreamEvent.TurnError -> {
            OrchSentry.captureMessage(
                message = ev.message,
                area = "chat",
                action = "turn_error",
                level = SentryLevel.ERROR
            )
            emitNotice(ev.message)
            val base = ensureActiveMessage()
            if (base.error == null) {
                activeMessage = base.copy(error = ev.message)
            }
            PublishUrgency.NOW
        }

        is UiStreamEvent.TurnDone -> {
            finalizeActiveTurn(aborted = ev.aborted)
            PublishUrgency.NOW
        }
    }

    fun finalizeActiveTurn(aborted: Boolean) {
        commitOptimisticUserIfPresent()
        val msg = activeMessage
        if (msg != null) {
            val closedItems = msg.items.map { item ->
                when (item) {
                    is MessageItemView.Work -> if (item.active) item.copy(active = false, stopped = aborted) else item
                    is MessageItemView.Reasoning -> if (item.active) item.copy(active = false) else item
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
        onScheduleSessionsRefresh()
    }

    fun buildChatSnapshot(previous: ChatUi): ChatUi {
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
                            role = MessageRole.ASSISTANT,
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
        val hasUser = optimisticUser != null || committedMessages.any { it.role == MessageRole.USER }
        val usage = activeTurnUsage?.let(SessionTokenUsage::from) ?: sessionUsage
        return previous.copy(
            rows = rows,
            streaming = isStreaming,
            projectLocked = hasUser,
            usage = usage
        )
    }
}
