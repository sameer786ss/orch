package com.orch.app.chat

import androidx.compose.runtime.Immutable
import com.orch.app.protocol.ChatItem
import com.orch.app.protocol.ChatMessage
import com.orch.app.protocol.MessageAttachment
import com.orch.app.protocol.PendingApprovalItem
import com.orch.app.protocol.PendingSuspensionItem

@Immutable
sealed interface ChatRow {
    val key: String
}

@Immutable
data class UserRow(
    override val key: String,
    val text: String,
    val attachments: List<MessageAttachment>,
    val previewUris: List<String?> = emptyList(),
    val ts: Long? = null
) : ChatRow

@Immutable
data class WorkRow(
    override val key: String,
    val items: List<ChatItem>,
    val stopped: Boolean,
    val live: Boolean,
    val durationMs: Long? = null
) : ChatRow

@Immutable
data class TextRow(
    override val key: String,
    val text: String,
    val live: Boolean = false
) : ChatRow

@Immutable
data class PendingRow(
    override val key: String,
    val label: String = "Working"
) : ChatRow

@Immutable
data class NoticeRow(
    override val key: String,
    val text: String,
    val isError: Boolean
) : ChatRow

@Immutable
data class CopyRow(
    override val key: String,
    val text: String,
    val ts: Long? = null
) : ChatRow

@Immutable
data class QueuedRow(
    override val key: String,
    val text: String,
    val label: String = "Queued",
) : ChatRow

@Immutable
data class ApprovalRow(
    override val key: String,
    val approval: PendingApprovalItem,
) : ChatRow

@Immutable
data class SuspensionRow(
    override val key: String,
    val suspension: PendingSuspensionItem,
) : ChatRow

@Immutable
data class EarlierRow(val loading: Boolean, val failed: Boolean) : ChatRow {
    override val key: String = "earlier"
}

fun rowsOf(
    message: ChatMessage,
    cancelled: Boolean = false,
    previewUris: List<String?> = emptyList(),
    rowPrefix: String = message.id
): List<ChatRow> {
    if (message.isUser) {
        val timestamp = message.tsMillis.takeIf { it > 0L }
        return listOf(UserRow(rowPrefix, message.text.orEmpty(), message.attachments, previewUris, timestamp))
    }
    return rowsOfAssistantTurn(
        messages = listOf(message),
        streaming = message.streaming,
        awaitingNextStep = false,
        cancelled = cancelled,
        rowPrefix = rowPrefix,
    )
}

fun rowsOfAssistantTurn(
    messages: List<ChatMessage>,
    streaming: Boolean = false,
    awaitingNextStep: Boolean = false,
    cancelled: Boolean = false,
    rowPrefix: String = messages.firstOrNull()?.id ?: "turn",
): List<ChatRow> {
    if (messages.isEmpty()) return emptyList()

    val lastMsg = messages.last()
    val timestamp = lastMsg.tsMillis.takeIf { it > 0L }
    val notice = messages.lastOrNull { !it.notice.isNullOrBlank() }?.notice
    val error = messages.lastOrNull { !it.error.isNullOrBlank() }?.error
    val items = ArrayList<ChatItem>()
    for (msg in messages) {
        items.addAll(msg.items)
    }

    val rows = ArrayList<ChatRow>()
    var openWorkId: String? = null
    var openWorkItems = ArrayList<ChatItem>()
    var openWorkStopped = false
    var openWorkActive = false
    var openWorkDurationMs: Long? = null
    var workOrdinal = 0
    var textOrdinal = 0

    fun flushWork() {
        openWorkId ?: return
        if (openWorkItems.isNotEmpty() || openWorkActive || openWorkStopped) {
            rows += WorkRow(
                key = "$rowPrefix:w:${workOrdinal++}",
                items = openWorkItems,
                stopped = openWorkStopped,
                live = streaming && openWorkActive,
                durationMs = openWorkDurationMs
            )
        }
        openWorkId = null
        openWorkItems = ArrayList()
        openWorkStopped = false
        openWorkActive = false
        openWorkDurationMs = null
    }

    var index = 0
    while (index < items.size) {
        when (val item = items[index]) {
            is ChatItem.Work -> {
                if (openWorkId == null) {
                    openWorkId = item.id
                    openWorkStopped = item.stopped
                    openWorkActive = item.active
                    openWorkDurationMs = item.durationMs
                } else {
                    openWorkStopped = openWorkStopped || item.stopped
                    openWorkActive = item.active
                    if (item.durationMs != null) openWorkDurationMs = item.durationMs
                }
                index++
            }
            is ChatItem.Reasoning, is ChatItem.ToolCall -> {
                if (openWorkId == null) {
                    openWorkId = "$rowPrefix:w-auto:$index"
                    openWorkActive = streaming
                }
                openWorkItems += item
                index++
            }
            is ChatItem.Text -> {
                flushWork()
                var end = index + 1
                while (end < items.size && items[end] is ChatItem.Text) end++
                val run = items.subList(index, end).filterIsInstance<ChatItem.Text>()
                val live = streaming && end == items.size
                val text = if (live) {
                    run.joinToString("\n\n") { it.text.trimStart('\n') }
                } else {
                    run.joinToString("\n\n") { it.text.trim('\n') }
                }
                if (text.isNotBlank()) {
                    rows += TextRow("$rowPrefix:t:${textOrdinal++}", text, live)
                }
                index = end
            }
        }
    }
    flushWork()

    val lastWorkLive = (rows.lastOrNull() as? WorkRow)?.live == true
    if (streaming) {
        if (!notice.isNullOrBlank()) {
            rows += PendingRow("$rowPrefix:n", notice)
        } else if (!lastWorkLive && (rows.isEmpty() || awaitingNextStep)) {
            rows += PendingRow("$rowPrefix:p", "Working")
        }
    }
    error?.let { rows += NoticeRow("$rowPrefix:e", it, isError = true) }
    if (cancelled) rows += NoticeRow("$rowPrefix:x", "Stopped", isError = false)
    if (!streaming) {
        val copy = rows.filterIsInstance<TextRow>().joinToString("\n\n") { it.text.trim() }
        if (copy.isNotBlank() || timestamp != null) rows += CopyRow("$rowPrefix:c", copy, timestamp)
    }
    return rows
}
