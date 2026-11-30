package com.orch.app.chat

import androidx.compose.runtime.Immutable
import uniffi.orch_protocol.AttachmentView
import uniffi.orch_protocol.ChatMessageView
import uniffi.orch_protocol.MessageItemView
import uniffi.orch_protocol.MessageRole
import uniffi.orch_protocol.ToolStatus

@Immutable
sealed interface ChatRow {
    val key: String
}

@Immutable
data class UserRow(
    override val key: String,
    val text: String,
    val attachments: List<AttachmentView>,
    val previewUris: List<String?> = emptyList()
) : ChatRow

@Immutable
data class WorkRow(
    override val key: String,
    val items: List<MessageItemView>,
    val durationSeconds: Long?,
    val stopped: Boolean,
    val live: Boolean
) : ChatRow

@Immutable
data class TextRow(
    override val key: String,
    val text: String,
    val live: Boolean = false
) : ChatRow

@Immutable
data class CompactionRow(
    override val key: String,
    val originalMessageCount: Int
) : ChatRow

@Immutable
data class PendingRow(
    override val key: String,
    val label: String = "Thinking"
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
    val text: String
) : ChatRow

@Immutable
data class EarlierRow(val loading: Boolean, val failed: Boolean) : ChatRow {
    override val key: String = "earlier"
}

fun buildRows(messages: List<ChatMessageView>): List<ChatRow> = messages.flatMap { rowsOf(it) }

fun rowsOf(
    message: ChatMessageView,
    cancelled: Boolean = false,
    previewUris: List<String?> = emptyList()
): List<ChatRow> {
    if (message.role == MessageRole.USER) {
        return listOf(UserRow(message.id, message.text.orEmpty(), message.attachments, previewUris))
    }

    val rows = ArrayList<ChatRow>()
    val items = message.items
    var openWorkId: String? = null
    var openWorkItems = ArrayList<MessageItemView>()
    var openWorkDuration: Long? = null
    var openWorkStopped = false
    var openWorkActive = false

    fun flushWork() {
        val workId = openWorkId ?: return
        if (openWorkItems.isNotEmpty() || openWorkActive) {
            rows += WorkRow(
                key = "${message.id}:w:$workId",
                items = openWorkItems,
                durationSeconds = openWorkDuration,
                stopped = openWorkStopped,
                live = message.streaming && openWorkActive
            )
        }
        openWorkId = null
        openWorkItems = ArrayList()
        openWorkDuration = null
        openWorkStopped = false
        openWorkActive = false
    }

    var index = 0
    while (index < items.size) {
        when (val item = items[index]) {
            is MessageItemView.Work -> {
                flushWork()
                openWorkId = item.id
                openWorkDuration = item.durationSeconds?.toLong()
                openWorkStopped = item.stopped
                openWorkActive = item.active
                index++
            }
            is MessageItemView.Reasoning -> {
                if (openWorkId == null) {
                    openWorkId = "w-${item.id}"
                    openWorkActive = item.active
                }
                openWorkItems += item
                index++
            }
            is MessageItemView.ToolCall -> {
                if (openWorkId == null) {
                    openWorkId = "w-${item.id}"
                    openWorkActive = item.status == ToolStatus.RUNNING
                }
                openWorkItems += item
                index++
            }
            is MessageItemView.Compacted -> {
                flushWork()
                rows += CompactionRow(
                    key = "${message.id}:k:${item.id}",
                    originalMessageCount = item.originalMessageCount.toInt()
                )
                index++
            }
            is MessageItemView.Text -> {
                flushWork()
                var end = index + 1
                while (end < items.size && items[end] is MessageItemView.Text) end++
                val run = items.subList(index, end).filterIsInstance<MessageItemView.Text>()
                val text = run.joinToString("\n\n") { it.text.trim('\n') }
                val live = message.streaming && (end == items.size || run.last().active)
                if (text.isNotBlank()) {
                    rows += TextRow("${message.id}:t:${run.first().id}", text, live)
                }
                index = end
            }
        }
    }
    flushWork()

    val note = message.notice
    if (message.streaming) {
        if (!note.isNullOrBlank()) {
            rows += PendingRow("${message.id}:n", note)
        } else if (rows.isEmpty()) {
            rows += PendingRow("${message.id}:p", "Thinking")
        }
    }
    message.error?.let { rows += NoticeRow("${message.id}:e", it, isError = true) }
    if (cancelled) rows += NoticeRow("${message.id}:x", "Stopped", isError = false)
    if (!message.streaming) {
        val copy = rows.filterIsInstance<TextRow>().joinToString("\n\n") { it.text.trim() }
        if (copy.isNotBlank()) rows += CopyRow("${message.id}:c", copy)
    }
    return rows
}
