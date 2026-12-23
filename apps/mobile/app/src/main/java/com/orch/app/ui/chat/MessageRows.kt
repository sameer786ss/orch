package com.orch.app.ui.chat

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CompactionRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.NoticeRow
import com.orch.app.chat.PendingRow
import com.orch.app.chat.TextRow
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.TimelineBlock
import com.orch.app.protocol.WorkedItem
import com.orch.app.protocol.model.AttachmentInput
import com.orch.app.protocol.model.WorkedToolCallStatus
import com.orch.app.ui.components.OrchCopyButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.formatTokenCount
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchShapes
import com.orch.app.ui.theme.OrchTheme
import kotlinx.coroutines.delay
import java.text.DateFormat
import java.util.Date
import java.util.Locale

private val Whitespace = Regex("\\s+")
private const val USER_PROMPT_COLLAPSED_LINES = 6
private const val MAX_FILE_CHIPS = 3
private val WriteToolNames = setOf("write_file", "replace_file_content", "multi_replace_file_content")

@Immutable
data class ChangedFile(val path: String, val name: String)

fun changedFiles(items: List<WorkedItem>): List<ChangedFile> =
    items.asSequence()
        .filterIsInstance<WorkedItem.ToolCall>()
        .filter { call ->
            call.toolName in WriteToolNames &&
                call.isError != true &&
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

@Composable
fun ChatRowView(
    row: ChatRow,
    onOpenWork: (WorkRow) -> Unit,
    onOpenFile: (String) -> Unit,
) {
    when (row) {
        is UserRow -> UserMessage(row)
        is WorkRow -> WorkLine(row, onOpenWork, onOpenFile)
        is TextRow -> SelectionContainer { ChatMarkdown(row.text) }
        is CompactionRow -> CompactionLine(row.block)
        is PendingRow -> ActiveStatusRow(label = row.label, modifier = Modifier.heightIn(min = 32.dp))
        is NoticeRow -> OrchNotice(text = row.text, isError = row.isError)
        is CopyRow -> TurnActions(row.text, ts = row.ts)
    }
}

@Composable
internal fun ActiveStatusRow(
    label: String,
    modifier: Modifier = Modifier,
    accent: Boolean = false
) {
    val colors = OrchTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
    ) {
        OrchLoader(size = 16.dp, color = colors.accent)
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize, fontFeatureSettings = "tnum"),
            color = if (accent) colors.accentInk else colors.textSecondary,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

private fun Modifier.maxWidthFraction(fraction: Float, maxCap: Dp) =
    layout { measurable, constraints ->
        val maxPx = (constraints.maxWidth * fraction).toInt().coerceAtMost(maxCap.roundToPx())
        val placeable = measurable.measure(constraints.copy(minWidth = 0, maxWidth = maxPx))
        layout(placeable.width, placeable.height) {
            placeable.placeRelative(0, 0)
        }
    }

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UserMessage(row: UserRow) {
    val colors = OrchTheme.colors
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        horizontalAlignment = Alignment.End,
        modifier = Modifier.fillMaxWidth()
    ) {
        if (row.attachments.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                row.attachments.forEach { attachment -> SentAttachment(attachment) }
            }
        }
        if (row.text.isNotBlank()) {
            var expanded by rememberSaveable(row.key) { mutableStateOf(false) }
            var overflowing by remember(row.key, row.text) { mutableStateOf(false) }
            Surface(
                shape = OrchShapes.Bubble,
                color = colors.containerHigh,
                contentColor = colors.text,
                modifier = Modifier
                    .maxWidthFraction(0.84f, 480.dp)
                    .animateContentSize(MaterialTheme.motionScheme.defaultSpatialSpec())
            ) {
                SelectionContainer {
                    Text(
                        text = row.text,
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = if (expanded) Int.MAX_VALUE else USER_PROMPT_COLLAPSED_LINES,
                        overflow = TextOverflow.Ellipsis,
                        onTextLayout = { result -> if (!expanded) overflowing = result.hasVisualOverflow },
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp)
                    )
                }
            }
            if (overflowing || expanded) {
                Text(
                    text = if (expanded) "Show less" else "Show more",
                    style = MaterialTheme.typography.labelMedium,
                    color = colors.textSecondary,
                    modifier = Modifier
                        .clip(CircleShape)
                        .clickable(role = Role.Button) { expanded = !expanded }
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                )
            }
        }
    }
}

@Composable
private fun SentAttachment(attachment: AttachmentInput) {
    val colors = OrchTheme.colors
    val mime = attachment.mime.trim().lowercase(Locale.ROOT)
    if (mime.startsWith("image/")) {
        AsyncImage(
            model = attachment.dataUrl,
            contentDescription = attachment.name,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .size(64.dp)
                .clip(RoundedCornerShape(16.dp))
        )
    } else {
        Surface(
            shape = CircleShape,
            color = colors.container,
            contentColor = colors.text
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .heightIn(min = 36.dp)
                    .padding(start = 10.dp, end = 14.dp)
            ) {
                FileIcon(name = attachment.name, size = 16.dp)
                Text(
                    text = attachment.name,
                    style = MaterialTheme.typography.labelMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 200.dp)
                )
            }
        }
    }
}

internal fun liveWorkStatus(items: List<WorkedItem>): String {
    for (i in items.indices.reversed()) {
        val item = items[i]
        if (item is WorkedItem.ToolCall &&
            (item.status == WorkedToolCallStatus.RUNNING || item.status == WorkedToolCallStatus.WAITING_APPROVAL)
        ) {
            val target = (item.display.filename ?: item.display.targetText ?: "")
                .replace(Whitespace, " ")
                .trim()
            val prefix = if (item.status == WorkedToolCallStatus.WAITING_APPROVAL) {
                "Waiting for approval"
            } else {
                item.display.activeLabel
            }
            return if (target.isNotEmpty() && item.status != WorkedToolCallStatus.WAITING_APPROVAL) "$prefix $target" else prefix
        }
        if (item is WorkedItem.Thought && item.finishedAt == null) {
            return "Thinking"
        }
    }
    return "Working"
}

internal fun stepCountLabel(count: Int): String? =
    if (count > 0) "$count ${if (count == 1) "step" else "steps"}" else null

internal data class WorkHeaderText(
    val inlineSummary: String,
    val sheetTitle: String,
    val sheetSubtitle: String?,
)

internal fun formatWorkHeader(row: WorkRow, duration: String?): WorkHeaderText {
    val steps = stepCountLabel(row.items.size)
    return when {
        row.live -> {
            val status = liveWorkStatus(row.items)
            val sub = listOfNotNull(duration, steps).joinToString(" · ").ifEmpty { null }
            WorkHeaderText(listOfNotNull(status, sub).joinToString(" · "), status, sub)
        }
        row.stopped -> {
            val sub = listOfNotNull(duration, steps).joinToString(" · ").ifEmpty { null }
            WorkHeaderText(listOfNotNull("Stopped", sub).joinToString(" · "), "Stopped", sub)
        }
        else -> {
            val sub = listOfNotNull(if (duration != null) "Worked for $duration" else "Worked", steps)
                .joinToString(" · ")
            WorkHeaderText(sub, "Activity", sub)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WorkLine(
    row: WorkRow,
    onOpenWork: (WorkRow) -> Unit,
    onOpenFile: (String) -> Unit
) {
    val colors = OrchTheme.colors
    val liveMs = rememberLiveDurationMs(row.live, row.startedAt, row.finishedAt, row.durationMs)
    val duration = formatDurationSeconds(liveMs, live = row.live)
    val title = formatWorkHeader(row, duration).inlineSummary
    val files = remember(row.items) { changedFiles(row.items) }
    val hasItems = row.items.isNotEmpty()
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .heightIn(min = 32.dp)
                .clip(RoundedCornerShape(10.dp))
                .then(if (hasItems) Modifier.clickable(role = Role.Button) { onOpenWork(row) } else Modifier)
                .padding(vertical = 4.dp)
        ) {
            if (row.live) {
                OrchLoader(size = 16.dp, color = colors.accent)
            } else {
                Symbol(
                    glyph = if (row.stopped) Symbols.Stop else Symbols.Checklist,
                    contentDescription = null,
                    size = 18.dp,
                    tint = colors.textSecondary
                )
            }
            Text(
                text = title,
                style = MaterialTheme.typography.labelMedium.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize, fontFeatureSettings = "tnum"),
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (hasItems) {
                Symbol(
                    glyph = Symbols.ChevronRight,
                    contentDescription = "View activity",
                    size = 18.dp,
                    tint = colors.textTertiary,
                    autoMirror = true
                )
            }
        }
        if (!row.live && files.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)
            ) {
                files.take(MAX_FILE_CHIPS).forEach { file ->
                    FileChip(name = file.name, onClick = { onOpenFile(file.path) })
                }
                if (files.size > MAX_FILE_CHIPS) {
                    FileChip(name = "+${files.size - MAX_FILE_CHIPS}", showIcon = false, onClick = { onOpenWork(row) })
                }
            }
        }
    }
}

@Composable
internal fun FileChip(
    name: String,
    onClick: () -> Unit,
    showIcon: Boolean = true
) {
    val colors = OrchTheme.colors
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = colors.container,
        contentColor = colors.text
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 32.dp)
                .padding(start = if (showIcon) 9.dp else 12.dp, end = 12.dp)
        ) {
            if (showIcon) FileIcon(name = name, size = 16.dp)
            Text(
                text = name,
                style = MaterialTheme.typography.labelMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 180.dp)
            )
        }
    }
}

@Composable
private fun CompactionLine(block: TimelineBlock.Compaction) {
    val colors = OrchTheme.colors
    val live = block.status == "running"
    val liveMs = rememberLiveDurationMs(live, block.startedAt, block.finishedAt, block.durationMs)
    val duration = formatDurationSeconds(liveMs, live = live)
    if (live) {
        ActiveStatusRow(
            label = listOfNotNull("Compacting context", duration).joinToString(" · "),
            modifier = Modifier.heightIn(min = 32.dp)
        )
        return
    }
    if (block.status == "failed") {
        OrchNotice(text = "Context compaction failed", isError = true)
        return
    }
    val label = buildString {
        append("Context compacted · ${formatTokenCount(block.tokensBefore)} → ${formatTokenCount(block.tokensAfter ?: 0L)}")
        if (duration != null) append(" · $duration")
    }
    val summary = block.summary?.trim()?.takeIf { it.isNotEmpty() }
    var expanded by rememberSaveable(block.id) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .heightIn(min = 32.dp)
                .clip(RoundedCornerShape(10.dp))
                .then(if (summary != null) Modifier.clickable(role = Role.Button) { expanded = !expanded } else Modifier)
                .padding(vertical = 4.dp)
        ) {
            Symbol(glyph = Symbols.Compress, contentDescription = null, size = 18.dp, tint = colors.textSecondary)
            Text(
                text = label,
                style = MaterialTheme.typography.labelMedium.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize, fontFeatureSettings = "tnum"),
                color = colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (summary != null) {
                Symbol(
                    glyph = if (expanded) Symbols.ExpandLess else Symbols.ExpandMore,
                    contentDescription = if (expanded) "Hide summary" else "Show summary",
                    size = 18.dp,
                    tint = colors.textTertiary
                )
            }
        }
        if (summary != null) {
            AnimatedVisibility(visible = expanded) {
                SelectionContainer {
                    Box(modifier = Modifier.padding(start = 26.dp, top = 4.dp, bottom = 4.dp)) {
                        ChatMarkdown(text = summary, color = colors.textSecondary, compact = true)
                    }
                }
            }
        }
    }
}

private fun formatMessageTime(ts: Long?): String? {
    if (ts == null || ts <= 0L) return null
    val ms = if (ts < 10_000_000_000L) ts * 1000L else ts
    return DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(ms))
}

@Composable
private fun TurnActions(text: String, ts: Long?) {
    val colors = OrchTheme.colors
    val locale = Locale.getDefault()
    val time = remember(ts, locale) { formatMessageTime(ts) }
    if (text.isBlank() && time == null) return
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        modifier = Modifier
            .fillMaxWidth()
            .offset(x = (-8).dp)
    ) {
        if (text.isNotBlank()) {
            OrchCopyButton(
                text = text,
                clipLabel = "response",
                contentDescription = "Copy response",
                size = 34.dp,
                iconSize = 18.dp
            )
        }
        if (time != null) {
            Text(
                text = time,
                style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                color = colors.textTertiary,
                modifier = Modifier.padding(start = if (text.isNotBlank()) 0.dp else 8.dp)
            )
        }
    }
}

internal fun formatDurationSeconds(ms: Long?, live: Boolean = false): String? {
    if (ms == null || ms < 0L) return null
    if (ms < 1_000L) return if (live) null else "<1s"
    val totalSec = (ms + 500L) / 1_000L
    val hours = totalSec / 3_600L
    val minutes = (totalSec % 3_600L) / 60L
    val seconds = totalSec % 60L
    return when {
        hours > 0L -> if (minutes > 0L) "${hours}h ${minutes}m" else "${hours}h"
        minutes > 0L -> if (seconds > 0L) "${minutes}m ${seconds}s" else "${minutes}m"
        else -> "${seconds}s"
    }
}

@Composable
internal fun rememberLiveDurationMs(
    active: Boolean,
    startedAt: Long,
    finishedAt: Long?,
    durationMs: Long?,
): Long? {
    if (!active) {
        return durationMs ?: finishedAt?.let { (it - startedAt).coerceAtLeast(0L) }
    }
    var liveMs by remember(active, startedAt) {
        mutableLongStateOf((System.currentTimeMillis() - startedAt).coerceAtLeast(0L))
    }
    LaunchedEffect(active, startedAt) {
        val baseMs = (System.currentTimeMillis() - startedAt).coerceAtLeast(0L)
        val anchor = SystemClock.elapsedRealtime()
        liveMs = baseMs
        while (true) {
            delay(500L)
            liveMs = baseMs + (SystemClock.elapsedRealtime() - anchor).coerceAtLeast(0L)
        }
    }
    return liveMs.takeIf { it >= 0L }
}
