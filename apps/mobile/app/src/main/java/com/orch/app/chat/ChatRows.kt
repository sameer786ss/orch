package com.orch.app.chat

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.mutableStateListOf
import com.orch.app.data.normalizeFilePath
import com.orch.app.protocol.TimelineBlock
import com.orch.app.protocol.WorkedItem
import com.orch.app.protocol.model.AttachmentInput
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.WorkedToolCallStatus

private val WriteToolNames = setOf("write_file", "replace_file_content", "multi_replace_file_content")

@Immutable
data class ChangedFile(val path: String, val name: String)

fun changedFiles(items: List<WorkedItem>): List<ChangedFile> =
    items.asSequence()
        .filterIsInstance<WorkedItem.ToolCall>()
        .filter { call ->
            call.toolName in WriteToolNames &&
                call.status != WorkedToolCallStatus.ERROR &&
                call.status != WorkedToolCallStatus.DENIED
        }
        .mapNotNull { call ->
            val path = call.display.fullPath?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            ChangedFile(path = path, name = call.display.filename ?: path.substringAfterLast('/'))
        }
        .distinctBy { it.path }
        .toList()

fun isWriteTool(toolName: String): Boolean = toolName in WriteToolNames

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

private fun rowsOfTimeline(
    files: Map<String, List<ChangedFile>>,
    blocks: List<TimelineBlock>,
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
                                    files = files[block.id].orEmpty(),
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
                                    text = block.text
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

                val turnCopyText = if (turnRunning || turn.pending) "" else turn.blocks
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

    return rows
}

@Immutable
class TimelineSnapshot(
    val blocks: List<TimelineBlock>,
    val files: Map<String, List<ChangedFile>>,
    val revision: Long,
    val historyVersion: Long,
    val turnStart: Int
) {
    companion object {
        val Empty = TimelineSnapshot(emptyList(), emptyMap(), 0, 0, 0)
    }
}

internal class TimelineBuffer {
    private val blocks = mutableStateListOf<TimelineBlock>()
    private val positions = HashMap<String, Int>()
    private val itemPositions = HashMap<String, Map<String, Int>>()
    private var files = emptyMap<String, List<ChangedFile>>()
    private var revision = 0L
    private var historyVersion = 0L
    private var turnStart = 0

    fun reset(initial: List<TimelineBlock> = emptyList()): TimelineSnapshot {
        blocks.clear()
        blocks.addAll(initial)
        positions.clear()
        itemPositions.clear()
        val fileMap = HashMap<String, List<ChangedFile>>()
        turnStart = 0
        blocks.forEachIndexed { index, block ->
            positions[block.id] = index
            if (block is TimelineBlock.User) turnStart = index
            if (block is TimelineBlock.Worked) {
                indexItems(block)
                val changes = changedFiles(block.items)
                if (changes.isNotEmpty()) fileMap[block.id] = changes
            }
        }
        files = fileMap
        historyVersion++
        return snapshot()
    }

    private fun indexItems(block: TimelineBlock.Worked) {
        itemPositions[block.id] = block.items.indices.associateBy { block.items[it].id }
    }

    private fun snapshot() = TimelineSnapshot(blocks.toList(), files, ++revision, historyVersion, turnStart)

    private fun replace(index: Int, block: TimelineBlock): TimelineSnapshot {
        if (index < turnStart) historyVersion++
        blocks[index] = block
        return snapshot()
    }

    fun put(block: TimelineBlock): TimelineSnapshot {
        val index = positions[block.id]
        if (index != null) {
            val old = blocks[index]
            if (old.seq != block.seq || old::class != block::class) {
                val reordered = blocks.toMutableList()
                reordered[index] = block
                return reset(reordered.sortedBy { it.seq })
            }
        } else {
            if (blocks.isNotEmpty() && block.seq < blocks.last().seq) {
                return reset((blocks + block).sortedBy { it.seq })
            }
            if (block is TimelineBlock.User) turnStart = blocks.size
            positions[block.id] = blocks.size
            blocks.add(block)
        }
        if (block is TimelineBlock.Worked) {
            indexItems(block)
            val changes = changedFiles(block.items)
            if (changes != files[block.id].orEmpty()) {
                files = if (changes.isEmpty()) files - block.id else files + (block.id to changes)
            }
        }
        return if (index == null) snapshot() else replace(index, block)
    }

    fun appendResponse(id: String, delta: String): TimelineSnapshot {
        val index = positions[id] ?: return snapshot()
        val block = blocks[index] as? TimelineBlock.Response ?: return snapshot()
        return replace(index, block.copy(text = block.text + delta))
    }

    fun putItem(blockId: String, item: WorkedItem): TimelineSnapshot {
        val index = positions[blockId] ?: return snapshot()
        val block = blocks[index] as? TimelineBlock.Worked ?: return snapshot()
        val items = block.items.toMutableList()
        val position = itemPositions[blockId]?.get(item.id)
        if (position == null) items.add(item) else items[position] = item
        return put(block.copy(items = items))
    }

    fun appendThought(blockId: String, itemId: String, delta: String): TimelineSnapshot {
        val index = positions[blockId] ?: return snapshot()
        val block = blocks[index] as? TimelineBlock.Worked ?: return snapshot()
        val position = itemPositions[blockId]?.get(itemId) ?: return snapshot()
        val thought = block.items[position] as? WorkedItem.Thought ?: return snapshot()
        val items = block.items.toMutableList()
        items[position] = thought.copy(text = thought.text + delta)
        return replace(index, block.copy(items = items))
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
            paths = files.values.asSequence().flatten().mapTo(HashSet()) { normalizeFilePath(it.path) }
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
            latestPrompt = (active.firstOrNull() as? TimelineBlock.User)?.id
        )
    }
}
