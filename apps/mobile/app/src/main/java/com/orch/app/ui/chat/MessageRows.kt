package com.orch.app.ui.chat

import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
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
import com.orch.app.protocol.model.ToolDisplay
import com.orch.app.protocol.model.ToolIcon
import com.orch.app.protocol.model.WorkedToolCallStatus
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchCopyButton
import com.orch.app.ui.components.OrchShimmerText
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMotion
import kotlinx.coroutines.delay
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.text.DateFormat
import java.util.Date
import java.util.Locale

private fun stringifyElement(el: JsonElement?): String = when (el) {
    null, JsonNull -> ""
    is JsonPrimitive -> el.contentOrNull ?: el.toString()
    else -> el.toString()
}

@Composable
fun ChatRowView(
    row: ChatRow,
    submittingInteractions: Set<String> = emptySet(),
    connectorIcons: Map<String, String> = emptyMap(),
    onOpenFile: (String) -> Unit,
    onApproveTool: ((String, ApprovalDecision) -> Unit)? = null,
    onRespondQuestion: ((String, String) -> Unit)? = null,
) {
    when (row) {
        is UserRow -> UserBubble(row)
        is WorkRow -> WorkBlock(row, connectorIcons, onOpenFile)
        is TextRow -> SelectionContainer { ChatMarkdown(row.text, incremental = row.live) }
        is CompactionRow -> CompactionBanner(row.block)
        is PendingRow -> OrchShimmerText(row.label)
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
            val bubbleShape = RoundedCornerShape(
                topStart = 13.dp,
                topEnd = 13.dp,
                bottomEnd = 4.dp,
                bottomStart = 13.dp
            )
            var expanded by rememberSaveable(row.key) { mutableStateOf(false) }
            var hasOverflow by remember(row.key, row.text) { mutableStateOf(false) }
            val chevronRotation by animateFloatAsState(
                targetValue = if (expanded) 180f else 0f,
                animationSpec = OrchMotion.SnappyFloat,
                label = "userPromptChevron"
            )
            Surface(
                shape = bubbleShape,
                color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.88f),
                border = OrchGlass.CardBorderHighlighted,
                modifier = Modifier
                    .maxWidthFraction(0.82f, 460.dp)
                    .animateContentSize(animationSpec = OrchMotion.GentleSize)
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
                                modifier = Modifier.rotate(chevronRotation)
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
            color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.84f),
            border = OrchGlass.CardBorder,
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
                color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.84f),
                border = OrchGlass.CardBorder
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

private fun liveWorkStatus(items: List<WorkedItem>): String {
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
    connectorIcons: Map<String, String>,
    onOpenFile: (String) -> Unit
) {
    var toggled by rememberSaveable(row.key) { mutableStateOf<Boolean?>(null) }
    val open = toggled ?: row.live
    val liveMs = rememberLiveDurationMs(row.live, row.startedAt, row.finishedAt, row.durationMs)
    val dur = formatDurationSeconds(liveMs, live = row.live)
    val stepCount = if (row.items.isNotEmpty()) "${row.items.size} ${if (row.items.size == 1) "step" else "steps"}" else null
    val title = when {
        row.live -> {
            val status = liveWorkStatus(row.items)
            if (dur != null) "$status · $dur" else status
        }
        row.stopped -> listOfNotNull("Stopped", dur, stepCount).joinToString(" · ")
        else -> listOfNotNull(if (dur != null) "Worked for $dur" else "Worked", stepCount).joinToString(" · ")
    }

    val chevronRotation by animateFloatAsState(
        targetValue = if (open) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "workChevron"
    )

    val hasItems = row.items.isNotEmpty()
    val dividerColor = OrchGlass.DividerColor

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 26.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .then(
                    if (hasItems) {
                        Modifier.clickable(role = Role.Button) { toggled = !open }
                    } else {
                        Modifier
                    }
                )
                .padding(vertical = 2.dp)
        ) {
            if (row.live) {
                OrchShimmerText(
                    text = title,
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
                    contentDescription = if (open) "Collapse details" else "Expand details",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp,
                    autoMirror = true,
                    modifier = Modifier.rotate(chevronRotation)
                )
            }
        }
        AnimatedVisibility(
            visible = open && hasItems,
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .padding(start = 6.dp, top = 2.dp, bottom = 2.dp)
                    .drawBehind {
                        drawLine(
                            color = dividerColor,
                            start = Offset(0f, 0f),
                            end = Offset(0f, size.height),
                            strokeWidth = OrchDimens.DividerThickness.toPx()
                        )
                    }
                    .padding(start = 12.dp)
            ) {
                row.items.forEach { item ->
                    androidx.compose.runtime.key(item.id) {
                        when (item) {
                            is WorkedItem.Thought -> ThinkingBlock(item)
                            is WorkedItem.ToolCall -> ToolRow(item, connectorIcons, onOpenFile)
                        }
                    }
                }
            }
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
        OrchShimmerText(text = label)
        return
    }
    val summary = block.summary?.trim()?.takeIf { it.isNotEmpty() }
    if (summary == null) {
        OrchBanner(text = label, isError = block.status == "failed")
        return
    }
    var expanded by rememberSaveable(block.id) { mutableStateOf(false) }
    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "compactionChevron"
    )
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 26.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .clickable(role = Role.Button) { expanded = !expanded }
                .padding(vertical = 2.dp)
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
                glyph = Codicons.ChevronRight,
                contentDescription = if (expanded) "Collapse summary" else "Expand summary",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 15.dp,
                autoMirror = true,
                modifier = Modifier.rotate(chevronRotation)
            )
        }
        AnimatedVisibility(
            visible = expanded,
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit
        ) {
            SelectionContainer {
                Box(modifier = Modifier.padding(start = 12.dp, top = 4.dp, bottom = 4.dp)) {
                    ChatMarkdown(
                        text = summary,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        compact = true,
                        incremental = false
                    )
                }
            }
        }
    }
}

@Composable
private fun ThinkingBlock(item: WorkedItem.Thought) {
    val active = item.finishedAt == null
    val hasContent = item.text.isNotBlank()
    var toggled by rememberSaveable(item.id) { mutableStateOf<Boolean?>(null) }
    val open = hasContent && (toggled ?: active)
    val liveMs = rememberLiveDurationMs(active, item.startedAt, item.finishedAt, item.durationMs)
    val dur = formatDurationSeconds(liveMs, live = active)
    val label = if (active) {
        if (dur != null) "Thinking · $dur" else "Thinking"
    } else {
        if (dur != null) "Thought for $dur" else "Thought"
    }

    val chevronRotation by animateFloatAsState(
        targetValue = if (open) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "thinkingChevron"
    )

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 26.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .then(
                    if (hasContent) {
                        Modifier.clickable(role = Role.Button) { toggled = !open }
                    } else {
                        Modifier
                    }
                )
                .padding(vertical = 2.dp)
        ) {
            if (active) {
                OrchShimmerText(
                    text = label,
                    modifier = Modifier.weight(1f, fill = false)
                )
            } else {
                Text(
                    text = label,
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
            if (hasContent) {
                Codicon(
                    glyph = Codicons.ChevronRight,
                    contentDescription = if (open) "Collapse thinking" else "Expand thinking",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp,
                    autoMirror = true,
                    modifier = Modifier.rotate(chevronRotation)
                )
            }
        }
        AnimatedVisibility(
            visible = open && hasContent,
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit
        ) {
            val thinkingScroll = rememberScrollState()
            var autoScroll by remember(item.id) { mutableStateOf(true) }
            LaunchedEffect(thinkingScroll) {
                snapshotFlow {
                    Triple(thinkingScroll.isScrollInProgress, thinkingScroll.value, thinkingScroll.maxValue)
                }.collect { (dragging, v, max) ->
                    if (max > 0) {
                        if (v >= max - 24) {
                            autoScroll = true
                        } else if (dragging) {
                            autoScroll = false
                        }
                    }
                }
            }
            LaunchedEffect(active, open, thinkingScroll.maxValue) {
                if (active && open && autoScroll && thinkingScroll.maxValue > 0) {
                    thinkingScroll.scrollTo(thinkingScroll.maxValue)
                }
            }
            SelectionContainer {
                Box(
                    modifier = Modifier
                        .padding(start = 12.dp, top = 4.dp, bottom = 4.dp)
                        .heightIn(max = 220.dp)
                        .verticalScroll(thinkingScroll)
                ) {
                    ChatMarkdown(
                        text = item.text.trimStart('\n'),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        compact = true,
                        incremental = active
                    )
                }
            }
        }
    }
}

@Composable
private fun ToolRow(
    item: WorkedItem.ToolCall,
    connectorIcons: Map<String, String>,
    onOpenFile: (String) -> Unit
) {
    var expanded by rememberSaveable(item.id) { mutableStateOf(false) }
    val output = remember(item.result) { stringifyElement(item.result).trim() }
    val display = item.display
    val expandable = output.isNotEmpty()
    val waitingApproval = item.status == WorkedToolCallStatus.WAITING_APPROVAL
    val live = item.status == WorkedToolCallStatus.RUNNING || waitingApproval
    val isFailed = item.isError == true || item.status == WorkedToolCallStatus.ERROR || item.status == WorkedToolCallStatus.DENIED

    val chevronRotation by animateFloatAsState(
        targetValue = if (expanded) 90f else 0f,
        animationSpec = OrchMotion.SnappyFloat,
        label = "toolChevron"
    )

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 26.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .then(
                    if (expandable) {
                        Modifier.clickable(role = Role.Button) { expanded = !expanded }
                    } else {
                        Modifier
                    }
                )
                .padding(vertical = 2.dp)
        ) {
            if (live) {
                OrchShimmerText(
                    text = if (waitingApproval) "Waiting approval" else display.activeLabel,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium)
                )
            } else {
                Text(
                    text = display.label.ifBlank { item.toolName },
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
            }
            ToolTarget(display, connectorIcons, onOpenFile, Modifier.weight(1f, fill = false))
            if (isFailed) {
                Codicon(
                    glyph = Codicons.Warning,
                    contentDescription = "Tool call failed",
                    tint = MaterialTheme.colorScheme.error,
                    size = 15.dp
                )
            }
            if (expandable) {
                Codicon(
                    glyph = Codicons.ChevronRight,
                    contentDescription = if (expanded) "Collapse details" else "Expand details",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp,
                    autoMirror = true,
                    modifier = Modifier.rotate(chevronRotation)
                )
            }
        }
        AnimatedVisibility(
            visible = expanded && expandable,
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp, bottom = 6.dp)
            ) {
                if (output.isNotEmpty()) {
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.85f),
                        border = OrchGlass.CardBorder,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 220.dp)
                    ) {
                        SelectionContainer {
                            Text(
                                text = output,
                                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .verticalScroll(rememberScrollState())
                                    .horizontalScroll(rememberScrollState())
                                    .padding(10.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun toolIconGlyph(icon: ToolIcon): String = when (icon) {
    ToolIcon.TERMINAL -> Codicons.Terminal
    ToolIcon.SEARCH -> Codicons.Search
    ToolIcon.GLOBE -> Codicons.Globe
    ToolIcon.BOOK -> Codicons.Book
    ToolIcon.CPU -> Codicons.Chip
    ToolIcon.ZAP_OFF -> Codicons.Warning
    ToolIcon.FOLDER -> Codicons.Folder
    ToolIcon.FILE -> Codicons.File
}

@Composable
private fun ToolTarget(
    display: ToolDisplay,
    connectorIcons: Map<String, String>,
    onOpenFile: (String) -> Unit,
    modifier: Modifier
) {
    val filename = display.filename
    if (display.connector == null && filename != null) {
        FileTag(display, filename, onOpenFile, modifier)
        return
    }
    val target = display.targetText
    val connectorIconUrl = display.connector?.lowercase(Locale.ROOT)?.let { connectorIcons[it] }
    if (target == null && connectorIconUrl == null) return

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        modifier = modifier
    ) {
        if (connectorIconUrl != null) {
            AsyncImage(
                model = connectorIconUrl,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = Modifier.size(14.dp)
            )
        } else if (display.icon == ToolIcon.FILE || display.icon == ToolIcon.FOLDER) {
            FileIcon(
                name = target.orEmpty(),
                isDir = display.icon == ToolIcon.FOLDER,
                size = 14.dp
            )
        } else {
            Codicon(
                glyph = toolIconGlyph(display.icon),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 14.dp
            )
        }
        if (target != null) {
            Text(
                text = target.replace(Whitespace, " "),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        }
    }
}

@Composable
private fun FileTag(display: ToolDisplay, filename: String, onOpenFile: (String) -> Unit, modifier: Modifier) {
    val path = display.fullPath
    val clickable = display.opensArtifact && path != null
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        modifier = modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .then(
                if (clickable) {
                    Modifier.clickable(role = Role.Button) { onOpenFile(path) }
                } else {
                    Modifier
                }
            )
            .padding(horizontal = 2.dp, vertical = 1.dp)
    ) {
        FileIcon(
            name = filename,
            size = 14.dp
        )
        val metricStyle = MaterialTheme.typography.bodyMedium.copy(fontFeatureSettings = "tnum")
        Text(
            text = filename,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false)
        )
        display.lineRange?.let {
            Text(it, style = metricStyle, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
            space = if (hasCopy) 0.dp else 4.dp,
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

private fun formatDurationSeconds(ms: Long?, live: Boolean = false): String? {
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
private fun rememberLiveDurationMs(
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
