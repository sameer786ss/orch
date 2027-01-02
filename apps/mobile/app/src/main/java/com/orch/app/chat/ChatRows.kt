package com.orch.app.chat

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.mutableStateListOf
import com.orch.app.data.isWriteToolName
import com.orch.app.data.clientNormalizeWorkspacePath
import com.orch.app.data.pathBasename
import com.orch.app.model.AttachmentInputDto
import com.orch.app.model.RunStatus
import com.orch.app.model.TimelineBlockBody
import com.orch.app.model.TimelineBlockDto
import com.orch.app.model.WorkedItemDto
import com.orch.app.model.WorkedToolCallStatus

@Immutable
data class ChangedFile(
    val path: String,
    val name: String,
    val added: Int = 0,
    val removed: Int = 0,
)

fun changedFiles(items: List<WorkedItemDto>): List<ChangedFile> {
    val byPath = linkedMapOf<String, ChangedFile>()
    for (item in items) {
        val call = (item as? WorkedItemDto.ToolCall)?.v1 ?: continue
        if (!isWriteToolName(call.toolName) ||
            call.status == WorkedToolCallStatus.ERROR ||
            call.status == WorkedToolCallStatus.DENIED
        ) continue
        val path = call.display.fullPath?.takeIf { it.isNotBlank() } ?: continue
        val existing = byPath[path]
        val added = call.display.linesAdded ?: 0
        val removed = call.display.linesRemoved ?: 0
        byPath[path] = if (existing == null) {
            ChangedFile(
                path = path,
                name = call.display.filename ?: pathBasename(path).ifEmpty { path },
                added = added,
                removed = removed,
            )
        } else {
            existing.copy(
                added = existing.added + added,
                removed = existing.removed + removed,
            )
        }
    }
    return byPath.values.toList()
}

@Immutable
sealed interface ChatRow {
    val key: String
}

@Immutable
data class UserRow(
    override val key: String,
    val text: String,
    val attachments: List<AttachmentInputDto>,
    val ts: Long? = null
) : ChatRow

@Immutable
data class WorkRow(
    override val key: String,
    val items: List<WorkedItemDto>,
    val files: List<ChangedFile>,
    val stopped: Boolean,
    val live: Boolean,
    val startedAt: Long,
    val finishedAt: Long? = null,
    val durationMs: Long? = null
) : ChatRow

@Immutable
data class TextRow(
    override val key: String,
    val text: String
) : ChatRow

@Immutable
data class CompactionRow(
    override val key: String,
    val id: String,
    val startedAt: Long,
    val finishedAt: Long?,
    val durationMs: Long?,
    val body: TimelineBlockBody.Compaction,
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

private sealed interface TimelineTurn {
    val key: String

    data class User(
        override val key: String,
        val block: TimelineBlockDto,
        val body: TimelineBlockBody.User,
    ) : TimelineTurn

    data class Bot(
        override val key: String,
        val blocks: MutableList<TimelineBlockDto> = mutableListOf(),
        var pending: Boolean = false,
    ) : TimelineTurn
}

private fun rowsOfTimeline(
    files: Map<String, List<ChangedFile>>,
    blocks: List<TimelineBlockDto>,
    runStatus: RunStatus?,
    errorMessage: String?,
): List<ChatRow> {
    val running = runStatus == RunStatus.RUNNING || runStatus == RunStatus.WAITING_INTERACTION
    val cancelled = runStatus == RunStatus.CANCELLED
    val lastBlock = blocks.lastOrNull()
    val showPending = running && (
        lastBlock == null ||
            lastBlock.body is TimelineBlockBody.User ||
            lastBlock.finishedAt != null
        )

    val turns = ArrayList<TimelineTurn>(blocks.size)
    for (block in blocks) {
        val body = block.body
        if (body is TimelineBlockBody.User) {
            turns += TimelineTurn.User(key = block.id, block = block, body = body)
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
                    text = turn.body.text,
                    attachments = turn.body.attachments,
                    ts = turn.block.startedAt,
                )
            }
            is TimelineTurn.Bot -> {
                val isLastTurn = turnIdx == turns.lastIndex
                val turnRunning = isLastTurn && running
                val lastVisibleBlock = turn.blocks.lastOrNull { b ->
                    when (val body = b.body) {
                        is TimelineBlockBody.Worked -> body.items.isNotEmpty() || (turnRunning && b.finishedAt == null)
                        is TimelineBlockBody.Response -> body.text.isNotBlank() || (turnRunning && b.finishedAt == null)
                        else -> true
                    }
                }
                var hasVisibleNonCompaction = false

                for (block in turn.blocks) {
                    when (val body = block.body) {
                        is TimelineBlockBody.Worked -> {
                            val live = turnRunning && block.finishedAt == null
                            val stopped = isLastTurn && block.id == lastVisibleBlock?.id && !running && cancelled
                            if (body.items.isNotEmpty() || live || stopped) {
                                hasVisibleNonCompaction = true
                                val elapsed = block.finishedAt?.let {
                                    block.durationMs ?: (it - block.startedAt).coerceAtLeast(0L)
                                }
                                rows += WorkRow(
                                    key = block.id,
                                    items = body.items,
                                    files = files[block.id].orEmpty(),
                                    stopped = stopped,
                                    live = live,
                                    startedAt = block.startedAt,
                                    finishedAt = block.finishedAt,
                                    durationMs = elapsed,
                                )
                            }
                        }
                        is TimelineBlockBody.Response -> {
                            val live = turnRunning && block.finishedAt == null
                            if (body.text.isNotBlank() || live) {
                                hasVisibleNonCompaction = true
                                rows += TextRow(
                                    key = block.id,
                                    text = body.text
                                )
                            }
                        }
                        is TimelineBlockBody.Compaction -> {
                            rows += CompactionRow(
                                key = block.id,
                                id = block.id,
                                startedAt = block.startedAt,
                                finishedAt = block.finishedAt,
                                durationMs = block.durationMs,
                                body = body,
                            )
                        }
                        is TimelineBlockBody.User -> error("Unexpected User block in Bot turn")
                    }
                }

                if (turn.pending) {
                    rows += PendingRow(key = "pending:work", label = "Working")
                }

                val turnCopyText = if (turnRunning || turn.pending) "" else turn.blocks
                    .mapNotNull { it.body as? TimelineBlockBody.Response }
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

    return rows
}

@Immutable
class TimelineSnapshot(
    val blocks: List<TimelineBlockDto>,
    val files: Map<String, List<ChangedFile>>,
    val revision: Long,
    val historyVersion: Long,
    val turnStart: Int
) {
    companion object {
        val Empty = TimelineSnapshot(emptyList(), emptyMap(), 0, 0, 0)

        fun fromBlocks(
            blocks: List<TimelineBlockDto>,
            revision: Long,
            historyVersion: Long,
        ): TimelineSnapshot {
            val fileMap = HashMap<String, List<ChangedFile>>()
            var turnStart = 0
            blocks.forEachIndexed { idx, block ->
                when (val body = block.body) {
                    is TimelineBlockBody.User -> turnStart = idx
                    is TimelineBlockBody.Worked -> {
                        val changes = changedFiles(body.items)
                        if (changes.isNotEmpty()) fileMap[block.id] = changes
                    }
                    else -> Unit
                }
            }
            return TimelineSnapshot(
                blocks = blocks,
                files = fileMap,
                revision = revision,
                historyVersion = historyVersion,
                turnStart = turnStart,
            )
        }
    }
}

@Immutable
class TimelineRows(
    val conversation: String,
    val revision: Long,
    val hasBlocks: Boolean,
    val rows: List<ChatRow>,
    val changedPaths: Set<String>,
    val latestPrompt: String?
)

internal class TimelineProjector {
    private val rows = mutableStateListOf<ChatRow>()
    private var version = -1L
    private var historySize = 0
    private var projectedUntil = 0
    private var conversation: String? = null
    private var files = emptyMap<String, List<ChangedFile>>()
    private var paths = emptySet<String>()

    fun project(key: String, snapshot: TimelineSnapshot, status: RunStatus?, error: String?): TimelineRows {
        if (files !== snapshot.files) {
            files = snapshot.files
            paths = files.values.asSequence().flatten().mapTo(HashSet()) { clientNormalizeWorkspacePath(null, it.path) }
        }
        val blocks = snapshot.blocks
        val start = snapshot.turnStart
        if (conversation != key || version != snapshot.historyVersion) {
            rows.clear()
            conversation = key
            version = snapshot.historyVersion
            projectedUntil = 0
        } else if (rows.size > historySize) {
            rows.subList(historySize, rows.size).clear()
        }
        if (projectedUntil < start) {
            rows.addAll(rowsOfTimeline(files, blocks.subList(projectedUntil, start), null, null))
            projectedUntil = start
        }
        historySize = rows.size
        val active = blocks.subList(start, blocks.size)
        rows.addAll(rowsOfTimeline(files, active, status, error))
        return TimelineRows(
            conversation = key,
            revision = snapshot.revision,
            hasBlocks = blocks.isNotEmpty(),
            rows = rows.toList(),
            changedPaths = paths,
            latestPrompt = active.firstOrNull { it.body is TimelineBlockBody.User }?.id
        )
    }
}
