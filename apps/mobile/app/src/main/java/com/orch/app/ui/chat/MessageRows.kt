package com.orch.app.ui.chat

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.chat.ApprovalRow
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CompactionRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.NoticeRow
import com.orch.app.chat.PendingRow
import com.orch.app.chat.QuestionRow
import com.orch.app.chat.TextRow
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.TimelineBlock
import com.orch.app.protocol.WorkedItem
import com.orch.app.protocol.model.ApprovalDecision
import com.orch.app.protocol.model.AttachmentInput
import com.orch.app.protocol.model.WorkedToolCallStatus
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchCopyButton
import com.orch.app.ui.components.formatTokenCount
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import kotlinx.coroutines.delay
import java.text.DateFormat
import java.util.Date
import java.util.Locale

@Composable
fun ChatRowView(
    row: ChatRow,
    submittingInteractions: Set<String> = emptySet(),
    onOpenWork: (WorkRow) -> Unit,
    onApproveTool: ((String, ApprovalDecision) -> Unit)? = null,
    onRespondQuestion: ((String, String) -> Unit)? = null,
) {
    when (row) {
        is UserRow -> UserBubble(row)
        is WorkRow -> WorkBlock(row, onOpenWork)
        is TextRow -> SelectionContainer { ChatMarkdown(row.text) }
        is CompactionRow -> CompactionBanner(row.block)
        is PendingRow -> ActiveStatusRow(
            label = row.label,
            modifier = Modifier
                .heightIn(min = 32.dp)
                .padding(vertical = 4.dp)
        )
        is NoticeRow -> OrchBanner(text = row.text, isError = row.isError)
        is CopyRow -> CopyAction(row.text, ts = row.ts)
        is ApprovalRow -> if (onApproveTool != null) {
            InlineApprovalCard(
                interaction = row.interaction,
                submitting = row.interaction.id in submittingInteractions,
                onApprove = onApproveTool
            )
        }
        is QuestionRow -> if (onRespondQuestion != null) {
            InlineQuestionCard(
                interaction = row.interaction,
                submitting = row.interaction.id in submittingInteractions,
                onRespond = onRespondQuestion
            )
        }
    }
}

@Composable
internal fun ActiveStatusRow(
    label: String,
    modifier: Modifier = Modifier
) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        modifier = modifier
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(14.dp),
            strokeWidth = 1.5.dp
        )
        Text(
            text = label,
            style = MaterialTheme.typography.bodyMedium.copy(
                fontWeight = FontWeight.Medium,
                fontFeatureSettings = "tnum"
            ),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

private val Whitespace = Regex("\\s+")
private const val USER_PROMPT_COLLAPSED_LINES = 6

private fun Modifier.maxWidthFraction(fraction: Float, maxCap: androidx.compose.ui.unit.Dp) =
    layout { measurable, constraints ->
        val maxPx = (constraints.maxWidth * fraction).toInt().coerceAtMost(maxCap.roundToPx())
        val placeable = measurable.measure(constraints.copy(minWidth = 0, maxWidth = maxPx))
        layout(placeable.width, placeable.height) {
            placeable.placeRelative(0, 0)
        }
    }

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UserBubble(
    row: UserRow,
) {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        horizontalAlignment = Alignment.End,
        modifier = Modifier.fillMaxWidth()
    ) {
        if (row.attachments.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap, Alignment.End),
                verticalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = if (row.text.isNotBlank()) 4.dp else 0.dp)
            ) {
                row.attachments.forEach { attachment ->
                    AttachmentChip(attachment)
                }
            }
        }
        if (row.text.isNotBlank()) {
            var expanded by rememberSaveable(row.key) { mutableStateOf(false) }
            var hasOverflow by remember(row.key, row.text) { mutableStateOf(false) }
            Surface(
                shape = MaterialTheme.shapes.large,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                modifier = Modifier
                    .maxWidthFraction(0.82f, 460.dp)
                    .animateContentSize()
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV)
                ) {
                    SelectionContainer {
                        Text(
                            text = row.text,
                            style = MaterialTheme.typography.bodyLarge,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = if (expanded) Int.MAX_VALUE else USER_PROMPT_COLLAPSED_LINES,
                            overflow = TextOverflow.Ellipsis,
                            onTextLayout = { result ->
                                if (!expanded) {
                                    hasOverflow = result.hasVisualOverflow
                                }
                            }
                        )
                    }
                    if (hasOverflow || expanded) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                            modifier = Modifier
                                .padding(top = 4.dp)
                                .minimumInteractiveComponentSize()
                                .clip(MaterialTheme.shapes.extraSmall)
                                .clickable(role = Role.Button) { expanded = !expanded }
                                .padding(horizontal = 4.dp, vertical = 4.dp)
                        ) {
                            Text(
                                text = if (expanded) "Show less" else "Show more",
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            Codicon(
                                glyph = Codicons.ChevronDown,
                                contentDescription = if (expanded) "Collapse prompt" else "Expand prompt",
                                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                size = 14.dp,
                                modifier = Modifier.rotate(if (expanded) 180f else 0f)
                            )
                        }
                    }
                }
            }
        }
        if (row.text.isNotBlank() || row.ts != null) {
            CopyAction(
                text = row.text,
                ts = row.ts,
                contentDescription = "Copy prompt",
                clipLabel = "prompt",
                alignEnd = true
            )
        }
    }
}

@Composable
private fun AttachmentChip(
    attachment: AttachmentInput,
) {
    val imageModel = attachment.dataUrl
    val normalizedMime = attachment.mime.trim().lowercase(Locale.ROOT)
    val isImage = normalizedMime.startsWith("image/")
    val imageDescription = remember(attachment) {
        listOfNotNull(attachment.name, attachment.mime.takeIf { it.isNotBlank() }).joinToString(", ")
    }
    when {
        isImage -> Surface(
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.size(72.dp)
        ) {
            AsyncImage(
                model = imageModel,
                contentDescription = imageDescription,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxWidth()
            )
        }
        else -> {
            val detailLabel = remember(normalizedMime) {
                normalizedMime
                    .substringAfter('/', "")
                    .substringBefore(';')
                    .trim()
                    .takeIf { it.isNotEmpty() && it != "octet-stream" }
                    ?.uppercase(Locale.ROOT)
            }
            Surface(
                shape = MaterialTheme.shapes.small,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                ) {
                    FileIcon(
                        name = attachment.name,
                        size = 15.dp
                    )
                    Text(
                        text = attachment.name,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.widthIn(max = 200.dp)
                    )
                    if (detailLabel != null) {
                        Text(
                            text = detailLabel,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1
                        )
                    }
                }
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
                "Waiting approval: ${item.display.label}"
            } else {
                item.display.activeLabel
            }
            return if (target.isNotEmpty()) "$prefix $target" else prefix
        }
        if (item is WorkedItem.Thought && item.finishedAt == null) {
            return "Thinking"
        }
    }
    return "Working"
}

@Composable
private fun WorkBlock(
    row: WorkRow,
    onOpenWork: (WorkRow) -> Unit
) {
    val liveMs = rememberLiveDurationMs(row.live, row.startedAt, row.finishedAt, row.durationMs)
    val dur = formatDurationSeconds(liveMs, live = row.live)
    val stepCount = if (row.items.isNotEmpty()) "${row.items.size} ${if (row.items.size == 1) "step" else "steps"}" else null
    val title = when {
        row.live -> {
            val status = liveWorkStatus(row.items)
            listOfNotNull(status, dur, stepCount).joinToString(" · ")
        }
        row.stopped -> listOfNotNull("Stopped", dur, stepCount).joinToString(" · ")
        else -> listOfNotNull(if (dur != null) "Worked for $dur" else "Worked", stepCount).joinToString(" · ")
    }

    val hasItems = row.items.isNotEmpty()
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier
            .heightIn(min = 32.dp)
            .clip(MaterialTheme.shapes.extraSmall)
            .then(
                if (hasItems) {
                    Modifier.clickable(role = Role.Button) { onOpenWork(row) }
                } else {
                    Modifier
                }
            )
            .padding(vertical = 4.dp)
    ) {
        if (row.live) {
            ActiveStatusRow(
                label = title,
                modifier = Modifier.weight(1f, fill = false)
            )
        } else {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium.copy(
                    fontWeight = FontWeight.Medium,
                    fontFeatureSettings = "tnum"
                ),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
        }
        if (hasItems) {
            Codicon(
                glyph = Codicons.ChevronRight,
                contentDescription = "View activity details",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 15.dp,
                autoMirror = true
            )
        }
    }
}

@Composable
private fun CompactionBanner(block: TimelineBlock.Compaction) {
    val live = block.status == "running"
    val liveMs = rememberLiveDurationMs(live, block.startedAt, block.finishedAt, block.durationMs)
    val dur = formatDurationSeconds(liveMs, live = live)
    val label = when {
        live ->
            if (dur != null) "Compacting context (${block.thresholdPct}%) · $dur"
            else "Compacting context (${block.thresholdPct}%)"
        block.status == "failed" -> "Context compaction failed"
        else -> buildString {
            append("Context compacted (${formatTokenCount(block.tokensBefore)} → ${formatTokenCount(block.tokensAfter ?: 0L)})")
            if (dur != null) append(" · $dur")
        }
    }
    if (live) {
        ActiveStatusRow(
            label = label,
            modifier = Modifier
                .heightIn(min = 32.dp)
                .padding(vertical = 4.dp)
        )
        return
    }
    val summary = block.summary?.trim()?.takeIf { it.isNotEmpty() }
    if (summary == null) {
        OrchBanner(text = label, isError = block.status == "failed")
        return
    }
    var expanded by rememberSaveable(block.id) { mutableStateOf(false) }
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 32.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .clickable(role = Role.Button) { expanded = !expanded }
                .padding(vertical = 4.dp)
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.bodyMedium.copy(
                    fontWeight = FontWeight.Medium,
                    fontFeatureSettings = "tnum"
                ),
                color = if (block.status == "failed") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            Codicon(
                glyph = if (expanded) Codicons.ChevronDown else Codicons.ChevronRight,
                contentDescription = if (expanded) "Collapse summary" else "Expand summary",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 15.dp,
                autoMirror = !expanded
            )
        }
        AnimatedVisibility(visible = expanded) {
            SelectionContainer {
                Box(modifier = Modifier.padding(start = 12.dp, top = 4.dp, bottom = 4.dp)) {
                    ChatMarkdown(
                        text = summary,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        compact = true
                    )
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
private fun CopyAction(
    text: String,
    ts: Long? = null,
    contentDescription: String = "Copy response",
    clipLabel: String = "response",
    alignEnd: Boolean = false
) {
    val locale = Locale.getDefault()
    val timeText = remember(ts, locale) { formatMessageTime(ts) }
    val hasCopy = text.isNotBlank()
    if (!hasCopy && timeText == null) return

    val copyButtonSize = 32.dp
    val copyIconSize = 16.dp
    val copyIconInset = (copyButtonSize - copyIconSize) / 2

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(
            space = 0.dp,
            alignment = if (alignEnd) Alignment.End else Alignment.Start
        ),
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (hasCopy) {
                    Modifier.offset(x = if (alignEnd) copyIconInset else -copyIconInset)
                } else {
                    Modifier
                }
            )
    ) {
        if (alignEnd && timeText != null) {
            Text(
                text = timeText,
                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f)
            )
        }
        if (hasCopy) {
            OrchCopyButton(
                text = text,
                clipLabel = clipLabel,
                contentDescription = contentDescription,
                iconSize = copyIconSize,
                buttonSize = copyButtonSize,
                defaultTint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.78f)
            )
        }
        if (!alignEnd && timeText != null) {
            Text(
                text = timeText,
                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f)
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
