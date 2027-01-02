package com.orch.app.ui.chat

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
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
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import coil3.compose.AsyncImage
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CompactionRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.NoticeRow
import com.orch.app.chat.PendingRow
import com.orch.app.chat.TextRow
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.ui.components.OrchCopyButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.data.formatTokens
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import kotlinx.coroutines.delay
import com.orch.app.model.AttachmentInputDto
import com.orch.app.model.CompactionStatus
import com.orch.app.model.TimelineBlockBody
import com.orch.app.model.WorkedItemDto
import com.orch.app.model.WorkedToolCallStatus
import com.orch.app.data.formatDurationSeconds
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

private val Whitespace = Regex("\\s+")
private const val USER_PROMPT_COLLAPSED_LINES = 6
private const val MAX_FILE_CHIPS = 3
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
        is CompactionRow -> CompactionLine(row)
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
    val scheme = MaterialTheme.colorScheme
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
    ) {
        OrchLoader(size = 16.dp, color = scheme.primary)
        Text(
            text = label,
            style = OrchTextStyles.Status,
            color = if (accent) MaterialTheme.colorScheme.onPrimaryContainer else scheme.onSurfaceVariant,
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
    val scheme = MaterialTheme.colorScheme
    Column(
        verticalArrangement = Arrangement.spacedBy(6.dp),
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
                shape = MaterialTheme.shapes.largeIncreased,
                color = scheme.surfaceContainerHigh,
                contentColor = scheme.onSurface,
                modifier = Modifier.maxWidthFraction(0.84f, 480.dp)
            ) {
                SelectionContainer {
                    Text(
                        text = row.text,
                        style = MaterialTheme.typography.bodyMedium,
                        maxLines = if (expanded) Int.MAX_VALUE else USER_PROMPT_COLLAPSED_LINES,
                        overflow = TextOverflow.Ellipsis,
                        onTextLayout = { result -> if (!expanded) overflowing = result.hasVisualOverflow },
                        modifier = Modifier.padding(horizontal = OrchDimens.GroupGutter, vertical = 10.dp)
                    )
                }
            }
            if (overflowing || expanded) {
                Text(
                    text = if (expanded) "Show less" else "Show more",
                    style = MaterialTheme.typography.labelMedium,
                    color = scheme.onSurfaceVariant,
                    modifier = Modifier
                        .minimumInteractiveComponentSize()
                        .clip(CircleShape)
                        .clickable(role = Role.Button) { expanded = !expanded }
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                )
            }
        }
    }
}

@Composable
private fun SentAttachment(attachment: AttachmentInputDto) {
    val scheme = MaterialTheme.colorScheme
    val mime = attachment.mime.trim().lowercase(Locale.ROOT)
    if (mime.startsWith("image/")) {
        AsyncImage(
            model = attachment.dataUrl,
            contentDescription = attachment.name,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .size(64.dp)
                .clip(MaterialTheme.shapes.large)
        )
    } else {
        Surface(
            shape = CircleShape,
            color = scheme.surfaceContainer,
            contentColor = scheme.onSurface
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

internal fun liveWorkStatus(items: List<WorkedItemDto>): String {
    for (i in items.indices.reversed()) {
        val item = items[i]
        if (item is WorkedItemDto.ToolCall &&
            (item.v1.status == WorkedToolCallStatus.RUNNING || item.v1.status == WorkedToolCallStatus.WAITING_APPROVAL)
        ) {
            val target = (item.v1.display.filename ?: item.v1.display.targetText ?: "")
                .replace(Whitespace, " ")
                .trim()
            val prefix = if (item.v1.status == WorkedToolCallStatus.WAITING_APPROVAL) {
                "Waiting for approval"
            } else {
                item.v1.display.activeLabel
            }
            return if (target.isNotEmpty() && item.v1.status != WorkedToolCallStatus.WAITING_APPROVAL) "$prefix $target" else prefix
        }
        if (item is WorkedItemDto.Thought && item.v1.finishedAt == null) {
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
    val scheme = MaterialTheme.colorScheme
    val liveMs = rememberLiveDurationMs(row.live, row.startedAt, row.finishedAt, row.durationMs)
    val duration = formatDurationSeconds(liveMs, live = row.live)
    val title = formatWorkHeader(row, duration).inlineSummary
    val files = row.files
    val hasItems = row.items.isNotEmpty()
    Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.fillMaxWidth()
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .heightIn(min = 36.dp)
                .clip(MaterialTheme.shapes.small)
                .then(if (hasItems) Modifier.clickable(role = Role.Button) { onOpenWork(row) } else Modifier)
                .padding(vertical = 4.dp)
        ) {
            if (row.live) {
                OrchLoader(size = 16.dp, color = scheme.primary)
            } else {
                Symbol(
                    glyph = if (row.stopped) Symbols.Stop else Symbols.Checklist,
                    contentDescription = null,
                    size = 18.dp,
                    tint = scheme.onSurfaceVariant
                )
            }
            Text(
                text = title,
                style = OrchTextStyles.Status,
                color = scheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (hasItems) {
                Symbol(
                    glyph = Symbols.ChevronRight,
                    contentDescription = "View activity",
                    size = 18.dp,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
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
                    FileChip(
                        name = file.name,
                        added = file.added,
                        removed = file.removed,
                        onClick = { onOpenFile(file.path) }
                    )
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
    showIcon: Boolean = true,
    added: Int = 0,
    removed: Int = 0,
) {
    val scheme = MaterialTheme.colorScheme
    Surface(
        onClick = onClick,
        shape = CircleShape,
        color = scheme.surfaceContainer,
        contentColor = scheme.onSurface
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 34.dp)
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
            if (added > 0) {
                Text(
                    text = "+$added",
                    style = com.orch.app.ui.theme.OrchTextStyles.MetaTabular,
                    color = com.orch.app.ui.theme.OrchTheme.colors.success,
                    maxLines = 1,
                )
            }
            if (removed > 0) {
                Text(
                    text = "-$removed",
                    style = com.orch.app.ui.theme.OrchTextStyles.MetaTabular,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 1,
                )
            }
        }
    }
}

@Composable
private fun CompactionLine(row: CompactionRow) {
    val scheme = MaterialTheme.colorScheme
    val body = row.body
    val live = body.status == CompactionStatus.RUNNING
    val liveMs = rememberLiveDurationMs(live, row.startedAt, row.finishedAt, row.durationMs)
    val duration = formatDurationSeconds(liveMs, live = live)
    if (live) {
        ActiveStatusRow(
            label = listOfNotNull("Compacting context", duration).joinToString(" · "),
            modifier = Modifier.heightIn(min = 32.dp)
        )
        return
    }
    if (body.status == CompactionStatus.FAILED) {
        OrchNotice(text = "Context compaction failed", isError = true)
        return
    }
    val label = buildString {
        append("Context compacted · ${formatTokens(body.tokensBefore)} → ${formatTokens(body.tokensAfter ?: 0L)}")
        if (duration != null) append(" · $duration")
    }
    val summary = body.summary?.trim()?.takeIf { it.isNotEmpty() }
    var expanded by rememberSaveable(row.id) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .heightIn(min = 36.dp)
                .clip(MaterialTheme.shapes.small)
                .then(if (summary != null) Modifier.clickable(role = Role.Button) { expanded = !expanded } else Modifier)
                .padding(vertical = 4.dp)
        ) {
            Symbol(glyph = Symbols.Compress, contentDescription = null, size = 18.dp, tint = scheme.onSurfaceVariant)
            Text(
                text = label,
                style = OrchTextStyles.Status,
                color = scheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            if (summary != null) {
                Symbol(
                    glyph = if (expanded) Symbols.ExpandLess else Symbols.ExpandMore,
                    contentDescription = if (expanded) "Hide summary" else "Show summary",
                    size = 18.dp,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
        if (summary != null) {
            AnimatedVisibility(visible = expanded) {
                SelectionContainer {
                    Box(modifier = Modifier.padding(start = 26.dp, top = 4.dp, bottom = 4.dp)) {
                        ChatMarkdown(text = summary, color = scheme.onSurfaceVariant, compact = true)
                    }
                }
            }
        }
    }
}

private fun formatMessageTime(ts: Long?): String? {
    if (ts == null || ts <= 0L) return null
    val ms = if (ts < 10_000_000_000L) ts * 1000L else ts
    return DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)
        .withLocale(Locale.getDefault())
        .format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
}

@Composable
private fun TurnActions(text: String, ts: Long?) {
    val locale = Locale.getDefault()
    val time = remember(ts, locale) { formatMessageTime(ts) }
    if (text.isBlank() && time == null) return
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 36.dp)
    ) {
        if (text.isNotBlank()) {
            OrchCopyButton(
                text = text,
                clipLabel = "response",
                contentDescription = "Copy response",
                compact = true,
            )
        }
        if (time != null) {
            Text(
                text = time,
                style = OrchTextStyles.LabelSmallTabular,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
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
    val lifecycle = LocalLifecycleOwner.current
    LaunchedEffect(lifecycle, startedAt) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            val base = (System.currentTimeMillis() - startedAt).coerceAtLeast(0L)
            val anchor = SystemClock.elapsedRealtime()
            while (true) {
                liveMs = base + SystemClock.elapsedRealtime() - anchor
                delay(1000L)
            }
        }
    }
    return liveMs
}
