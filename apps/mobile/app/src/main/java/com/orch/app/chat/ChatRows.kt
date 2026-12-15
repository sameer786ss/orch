package com.orch.app.chat

import androidx.compose.runtime.Immutable
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.TimelineBlock
import com.orch.app.protocol.WorkedItem
import com.orch.app.protocol.model.AttachmentInput
import com.orch.app.protocol.model.RunStatus

@Immutable
sealed interface ChatRow {
    val key: String
}

@Immutable
data class UserRow(
    override val key: String,
    val text: String,
    val attachments: List<AttachmentInput>,
    val ts: Long? = null
) : ChatRow

@Immutable
data class WorkRow(
    override val key: String,
    val items: List<WorkedItem>,
    val stopped: Boolean,
    val live: Boolean,
    val startedAt: Long,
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
    val block: TimelineBlock.Compaction,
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
data class ApprovalRow(
    override val key: String,
    val interaction: Interaction.Approval,
) : ChatRow

@Immutable
data class QuestionRow(
    override val key: String,
    val interaction: Interaction.Question,
) : ChatRow

fun rowsOfTimeline(
    blocks: List<TimelineBlock>,
    pendingInteractions: List<Interaction>,
    runStatus: RunStatus?,
    errorMessage: String?,
): List<ChatRow> {
    val running = runStatus == RunStatus.RUNNING || runStatus == RunStatus.WAITING_INTERACTION
    val cancelled = runStatus == RunStatus.CANCELLED
    val rows = ArrayList<ChatRow>(blocks.size + 4)

    blocks.forEachIndexed { idx, block ->
        val isLast = idx == blocks.lastIndex
        when (block) {
            is TimelineBlock.User -> {
                rows += UserRow(
                    key = block.id,
                    text = block.text,
                    attachments = block.attachments,
                    ts = block.startedAt,
                )
            }
            is TimelineBlock.Worked -> {
                val live = block.finishedAt == null
                val elapsed = if (block.finishedAt != null) {
                    block.durationMs ?: (block.finishedAt - block.startedAt).coerceAtLeast(0L)
                } else {
                    (System.currentTimeMillis() - block.startedAt).coerceAtLeast(0L)
                }
                rows += WorkRow(
                    key = block.id,
                    items = block.items,
                    stopped = isLast && !running && cancelled,
                    live = live,
                    startedAt = block.startedAt,
                    durationMs = elapsed,
                )
            }
            is TimelineBlock.Response -> {
                val live = block.finishedAt == null
                if (block.text.isNotBlank() || live) {
                    rows += TextRow(
                        key = block.id,
                        text = block.text,
                        live = live,
                    )
                }
                if (!live && block.text.isNotBlank()) {
                    rows += CopyRow(
                        key = "${block.id}:copy",
                        text = block.text.trim(),
                        ts = block.finishedAt ?: block.startedAt,
                    )
                }
            }
            is TimelineBlock.Compaction -> {
                rows += CompactionRow(
                    key = block.id,
                    block = block,
                )
            }
        }
    }

    val lastBlock = blocks.lastOrNull()
    val showPending = running && (
        lastBlock == null ||
            lastBlock is TimelineBlock.User ||
            (lastBlock is TimelineBlock.Response && lastBlock.finishedAt != null) ||
            (lastBlock is TimelineBlock.Compaction && lastBlock.finishedAt != null)
        )
    if (showPending) {
        rows += PendingRow(key = "pending:work", label = "Working")
    }

    if (!errorMessage.isNullOrBlank()) {
        rows += NoticeRow(key = "run:error", text = errorMessage, isError = true)
    }

    pendingInteractions.forEach { interaction ->
        when (interaction) {
            is Interaction.Approval -> rows += ApprovalRow(key = interaction.id, interaction = interaction)
            is Interaction.Question -> rows += QuestionRow(key = interaction.id, interaction = interaction)
        }
    }

    return rows
}
