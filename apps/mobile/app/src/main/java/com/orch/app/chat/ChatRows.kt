package com.orch.app.chat

import androidx.compose.runtime.Immutable
import com.orch.app.protocol.AttachmentViewDto
import com.orch.app.protocol.ChatMessageViewDto
import com.orch.app.protocol.MessageItemView
import com.orch.app.protocol.MessageRole

@Immutable
sealed interface ChatRow {
    val key: String
}

@Immutable
data class UserRow(
    override val key: String,
    val text: String,
    val attachments: List<AttachmentViewDto>,
    val previewUris: List<String?> = emptyList(),
    val ts: Long? = null
) : ChatRow

@Immutable
data class WorkRow(
    override val key: String,
    val items: List<MessageItemView>,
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
    val text: String,
    val ts: Long? = null
) : ChatRow

@Immutable
data class QueuedRow(
    override val key: String,
    val text: String
) : ChatRow

@Immutable
data class EarlierRow(val loading: Boolean, val failed: Boolean) : ChatRow {
    override val key: String = "earlier"
}

fun rowsOf(
    message: ChatMessageViewDto,
    cancelled: Boolean = false,
    previewUris: List<String?> = emptyList(),
    rowPrefix: String = message.id
): List<ChatRow> {
    val timestamp = message.ts.takeIf { it > 0L }
    if (message.role == MessageRole.USER) {
        return listOf(UserRow(rowPrefix, message.text.orEmpty(), message.attachments, previewUris, timestamp))
    }

    val isStreaming = message.streaming == true
    val rows = ArrayList<ChatRow>()
    val items = message.items
    var openWorkId: String? = null
    var openWorkItems = ArrayList<MessageItemView>()
    var openWorkStopped = false
    var openWorkActive = false
    var openWorkDurationMs: Long? = null
    var workOrdinal = 0
    var compactionOrdinal = 0
    var textOrdinal = 0

    fun flushWork() {
        openWorkId ?: return
        if (openWorkItems.isNotEmpty() || openWorkActive || openWorkStopped) {
            rows += WorkRow(
                key = "$rowPrefix:w:${workOrdinal++}",
                items = openWorkItems,
                stopped = openWorkStopped,
                live = isStreaming && openWorkActive,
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
            is MessageItemView.Work -> {
                flushWork()
                openWorkId = item.id
                openWorkStopped = item.stopped
                openWorkActive = item.active
                openWorkDurationMs = item.durationMs
                index++
            }
            is MessageItemView.Reasoning -> {
                openWorkItems += item
                index++
            }
            is MessageItemView.ToolCall -> {
                openWorkItems += item
                index++
            }
            is MessageItemView.Compacted -> {
                flushWork()
                rows += CompactionRow(
                    key = "$rowPrefix:k:${compactionOrdinal++}",
                    originalMessageCount = item.originalMessageCount.toInt()
                )
                index++
            }
            is MessageItemView.Text -> {
                flushWork()
                var end = index + 1
                while (end < items.size && items[end] is MessageItemView.Text) end++
                val run = items.subList(index, end).filterIsInstance<MessageItemView.Text>()
                val live = isStreaming && end == items.size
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

    val note = message.notice
    if (isStreaming) {
        if (!note.isNullOrBlank()) {
            rows += PendingRow("$rowPrefix:n", note)
        } else if (rows.isEmpty()) {
            rows += PendingRow("$rowPrefix:p", "Thinking")
        }
    }
    message.error?.let { rows += NoticeRow("$rowPrefix:e", it, isError = true) }
    if (cancelled) rows += NoticeRow("$rowPrefix:x", "Stopped", isError = false)
    if (!isStreaming) {
        val copy = rows.filterIsInstance<TextRow>().joinToString("\n\n") { it.text.trim() }
        if (copy.isNotBlank() || timestamp != null) rows += CopyRow("$rowPrefix:c", copy, timestamp)
    }
    return rows
}
