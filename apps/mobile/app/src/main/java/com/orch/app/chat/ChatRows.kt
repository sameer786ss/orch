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
    val finishedAt: Long? = null,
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

private sealed interface TimelineTurn {
    val key: String

    data class User(
        override val key: String,
        val block: TimelineBlock.User,
    ) : TimelineTurn

    data class Bot(
        override val key: String,
        val blocks: MutableList<TimelineBlock> = mutableListOf(),
        var pending: Boolean = false,
    ) : TimelineTurn
}

fun rowsOfTimeline(
    blocks: List<TimelineBlock>,
    pendingInteractions: List<Interaction>,
    runStatus: RunStatus?,
    errorMessage: String?,
): List<ChatRow> {
    val running = runStatus == RunStatus.RUNNING || runStatus == RunStatus.WAITING_INTERACTION
    val cancelled = runStatus == RunStatus.CANCELLED
    val lastBlock = blocks.lastOrNull()
    val showPending = running && (
        lastBlock == null ||
            lastBlock is TimelineBlock.User ||
            (lastBlock is TimelineBlock.Response && lastBlock.finishedAt != null) ||
            (lastBlock is TimelineBlock.Worked && lastBlock.finishedAt != null) ||
            (lastBlock is TimelineBlock.Compaction && lastBlock.finishedAt != null)
        )

    val turns = ArrayList<TimelineTurn>(blocks.size)
    for (block in blocks) {
        if (block is TimelineBlock.User) {
            turns += TimelineTurn.User(key = block.id, block = block)
            continue
        }
        val prev = turns.lastOrNull()
        if (prev is TimelineTurn.Bot) {
            prev.blocks += block
        } else {
            turns += TimelineTurn.Bot(key = block.id, blocks = mutableListOf(block))
        }
    }
    if (showPending) {
        val prev = turns.lastOrNull()
        if (prev is TimelineTurn.Bot) {
            prev.pending = true
        } else {
            turns += TimelineTurn.Bot(key = "pending:work", pending = true)
        }
    }

    val rows = ArrayList<ChatRow>(blocks.size + 4)
    turns.forEachIndexed { turnIdx, turn ->
        when (turn) {
            is TimelineTurn.User -> {
                rows += UserRow(
                    key = turn.block.id,
                    text = turn.block.text,
                    attachments = turn.block.attachments,
                    ts = turn.block.startedAt,
                )
            }
            is TimelineTurn.Bot -> {
                val isLastTurn = turnIdx == turns.lastIndex
                val turnRunning = isLastTurn && running
                val lastVisibleBlock = turn.blocks.lastOrNull { b ->
                    when (b) {
                        is TimelineBlock.Worked -> b.items.isNotEmpty() || (turnRunning && b.finishedAt == null)
                        is TimelineBlock.Response -> b.text.isNotBlank() || (turnRunning && b.finishedAt == null)
                        else -> true
                    }
                }
                var hasVisibleNonCompaction = false

                for (block in turn.blocks) {
                    when (block) {
                        is TimelineBlock.Worked -> {
                            val live = turnRunning && block.finishedAt == null
                            val stopped = isLastTurn && block.id == lastVisibleBlock?.id && !running && cancelled
                            if (block.items.isNotEmpty() || live || stopped) {
                                hasVisibleNonCompaction = true
                                val elapsed = block.finishedAt?.let {
                                    block.durationMs ?: (it - block.startedAt).coerceAtLeast(0L)
                                }
                                rows += WorkRow(
                                    key = block.id,
                                    items = block.items,
                                    stopped = stopped,
                                    live = live,
                                    startedAt = block.startedAt,
                                    finishedAt = block.finishedAt,
                                    durationMs = elapsed,
                                )
                            }
                        }
                        is TimelineBlock.Response -> {
                            val live = turnRunning && block.finishedAt == null
                            if (block.text.isNotBlank() || live) {
                                hasVisibleNonCompaction = true
                                rows += TextRow(
                                    key = block.id,
                                    text = block.text,
                                    live = live,
                                )
                            }
                        }
                        is TimelineBlock.Compaction -> {
                            rows += CompactionRow(
                                key = block.id,
                                block = block,
                            )
                        }
                        is TimelineBlock.User -> error("Unexpected User block in Bot turn")
                    }
                }

                if (turn.pending) {
                    rows += PendingRow(key = "pending:work", label = "Working")
                }

                val turnCopyText = turn.blocks
                    .filterIsInstance<TimelineBlock.Response>()
                    .map { it.text.trim() }
                    .filter { it.isNotEmpty() }
                    .joinToString("\n\n")
                val showTurnActions =
                    !turnRunning && !turn.pending && (turnCopyText.isNotEmpty() || hasVisibleNonCompaction)
                if (showTurnActions) {
                    rows += CopyRow(
                        key = "${turn.key}:copy",
                        text = turnCopyText,
                        ts = lastVisibleBlock?.let { it.finishedAt ?: it.startedAt },
                    )
                }
            }
        }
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
