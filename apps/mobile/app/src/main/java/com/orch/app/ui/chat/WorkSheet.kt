package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.WorkedItem
import com.orch.app.protocol.model.ToolDisplay
import com.orch.app.protocol.model.ToolIcon
import com.orch.app.protocol.model.WorkedToolCallStatus
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.CodeTextStyle
import com.orch.app.ui.theme.OrchTheme
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import java.util.Locale

private val WorkWhitespace = Regex("\\s+")

private fun stringifyElement(el: JsonElement?): String = when (el) {
    null, JsonNull -> ""
    is JsonPrimitive -> el.contentOrNull ?: el.toString()
    else -> el.toString()
}

@Composable
fun WorkSheet(
    row: WorkRow,
    connectorIcons: Map<String, String>,
    onOpenFile: (String) -> Unit,
    onDismiss: () -> Unit
) {
    OrchSheet(onDismiss = onDismiss) {
        WorkPanelContent(
            row = row,
            connectorIcons = connectorIcons,
            docked = false,
            onOpenFile = onOpenFile,
            onDismiss = onDismiss
        )
    }
}

@Composable
fun WorkPanelContent(
    row: WorkRow,
    connectorIcons: Map<String, String>,
    docked: Boolean,
    onOpenFile: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val liveMs = rememberLiveDurationMs(row.live, row.startedAt, row.finishedAt, row.durationMs)
    val duration = formatDurationSeconds(liveMs, live = row.live)
    val steps = stepCountLabel(row.items.size)
    val title = when {
        row.live -> liveWorkStatus(row.items)
        row.stopped -> "Stopped"
        else -> "Activity"
    }
    val subtitle = when {
        row.live || row.stopped -> listOfNotNull(duration, steps).joinToString(" · ").ifEmpty { null }
        else -> listOfNotNull(if (duration != null) "Worked for $duration" else "Worked", steps).joinToString(" · ")
    }
    val openFile: (String) -> Unit = { path ->
        if (!docked) onDismiss()
        onOpenFile(path)
    }
    Column(modifier = Modifier.fillMaxWidth()) {
        OrchSheetHeader(
            title = title,
            subtitle = subtitle,
            onClose = onDismiss,
            leading = if (row.live) {
                { OrchLoader(size = 22.dp, color = OrchTheme.colors.accent) }
            } else {
                null
            }
        )
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .then(
                    when {
                        docked -> Modifier.weight(1f)
                        row.items.isEmpty() -> Modifier.heightIn(min = 160.dp)
                        else -> Modifier.heightIn(max = 560.dp)
                    }
                )
        ) {
            if (row.items.isEmpty()) {
                OrchEmptyState(title = "No steps recorded")
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 2.dp, bottom = 20.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    itemsIndexed(row.items, key = { _, item -> item.id }) { index, item ->
                        val isLast = index == row.items.lastIndex
                        when (item) {
                            is WorkedItem.Thought -> ThoughtStep(item, isLast)
                            is WorkedItem.ToolCall -> ToolStep(item, isLast, connectorIcons, openFile)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TimelineStep(
    isLast: Boolean,
    icon: @Composable () -> Unit,
    body: @Composable () -> Unit
) {
    val spine = OrchTheme.colors.sheetContainer
    Row(
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .drawBehind {
                if (!isLast) {
                    val x = if (layoutDirection == LayoutDirection.Rtl) size.width - 16.dp.toPx() else 16.dp.toPx()
                    drawLine(
                        color = spine,
                        start = Offset(x, 36.dp.toPx()),
                        end = Offset(x, size.height - 2.dp.toPx()),
                        strokeWidth = 2.dp.toPx(),
                        cap = StrokeCap.Round
                    )
                }
            }
            .padding(bottom = 10.dp)
    ) {
        icon()
        Box(
            modifier = Modifier
                .weight(1f)
                .padding(top = 6.dp)
        ) {
            body()
        }
    }
}

@Composable
private fun StepIcon(
    glyph: String? = null,
    failed: Boolean = false,
    running: Boolean = false,
    imageUrl: String? = null
) {
    val colors = OrchTheme.colors
    Surface(
        shape = CircleShape,
        color = if (failed) colors.errorContainer else colors.sheetContainer,
        contentColor = if (failed) colors.error else colors.textSecondary,
        modifier = Modifier.size(32.dp)
    ) {
        Box(contentAlignment = Alignment.Center) {
            when {
                running -> OrchLoader(size = 18.dp, color = colors.accent)
                imageUrl != null && !failed -> AsyncImage(
                    model = imageUrl,
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(18.dp)
                )
                else -> Symbol(glyph = glyph ?: Symbols.Memory, contentDescription = null, size = 17.dp)
            }
        }
    }
}

@Composable
private fun ThoughtStep(item: WorkedItem.Thought, isLast: Boolean) {
    val colors = OrchTheme.colors
    val active = item.finishedAt == null
    val hasContent = item.text.isNotBlank()
    var toggled by rememberSaveable(item.id) { mutableStateOf<Boolean?>(null) }
    val open = hasContent && (toggled ?: active)
    val liveMs = rememberLiveDurationMs(active, item.startedAt, item.finishedAt, item.durationMs)
    val duration = formatDurationSeconds(liveMs, live = active)
    val label = if (active) {
        listOfNotNull("Thinking", duration).joinToString(" · ")
    } else {
        if (duration != null) "Thought for $duration" else "Thought"
    }
    TimelineStep(
        isLast = isLast,
        icon = { StepIcon(glyph = Symbols.Lightbulb, running = active) },
        body = {
            Column(modifier = Modifier.fillMaxWidth()) {
                StepHeader(
                    expandable = hasContent,
                    expanded = open,
                    onToggle = { toggled = !open }
                ) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelMedium.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize, fontFeatureSettings = "tnum"),
                        color = colors.textSecondary,
                        maxLines = 1
                    )
                }
                AnimatedVisibility(visible = open) {
                    SelectionContainer {
                        Box(modifier = Modifier.padding(top = 4.dp, bottom = 2.dp)) {
                            ChatMarkdown(text = item.text.trimStart('\n'), color = colors.textSecondary, compact = true)
                        }
                    }
                }
            }
        }
    )
}

@Composable
private fun StepHeader(
    expandable: Boolean,
    expanded: Boolean,
    onToggle: () -> Unit,
    content: @Composable () -> Unit
) {
    val colors = OrchTheme.colors
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .then(if (expandable) Modifier.clickable(role = Role.Button, onClick = onToggle) else Modifier)
            .heightIn(min = 22.dp)
    ) {
        Box(modifier = Modifier.weight(1f, fill = false)) { content() }
        if (expandable) {
            Symbol(
                glyph = if (expanded) Symbols.ExpandLess else Symbols.ExpandMore,
                contentDescription = if (expanded) "Collapse" else "Expand",
                size = 18.dp,
                tint = colors.textTertiary
            )
        }
    }
}

private fun toolGlyph(call: WorkedItem.ToolCall): String = when (call.display.icon) {
    ToolIcon.FILE -> if (isWriteTool(call.toolName)) Symbols.Edit else Symbols.Visibility
    ToolIcon.FOLDER -> Symbols.FolderOpen
    ToolIcon.TERMINAL -> Symbols.Terminal
    ToolIcon.SEARCH -> Symbols.Search
    ToolIcon.GLOBE -> Symbols.Language
    ToolIcon.BOOK -> Symbols.MenuBook
    ToolIcon.CPU -> if (call.toolName == "ask_user") Symbols.Help else Symbols.Memory
    ToolIcon.ZAP_OFF -> Symbols.Warning
    ToolIcon.TASKS -> Symbols.Checklist
}

@Composable
private fun ToolStep(
    item: WorkedItem.ToolCall,
    isLast: Boolean,
    connectorIcons: Map<String, String>,
    onOpenFile: (String) -> Unit
) {
    val colors = OrchTheme.colors
    var expanded by rememberSaveable(item.id) { mutableStateOf(false) }
    val output = remember(item.result) { stringifyElement(item.result).trim() }
    val display = item.display
    val waiting = item.status == WorkedToolCallStatus.WAITING_APPROVAL
    val running = item.status == WorkedToolCallStatus.RUNNING || waiting
    val failed = item.isError == true || item.status == WorkedToolCallStatus.ERROR || item.status == WorkedToolCallStatus.DENIED
    val connectorIcon = display.connector?.lowercase(Locale.ROOT)?.let { connectorIcons[it] }
    TimelineStep(
        isLast = isLast,
        icon = {
            StepIcon(
                glyph = if (failed) Symbols.Warning else toolGlyph(item),
                failed = failed,
                running = running,
                imageUrl = connectorIcon
            )
        },
        body = {
            Column(modifier = Modifier.fillMaxWidth()) {
                StepHeader(
                    expandable = output.isNotEmpty(),
                    expanded = expanded,
                    onToggle = { expanded = !expanded }
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text(
                            text = when {
                                waiting -> "Waiting for approval"
                                running -> display.activeLabel
                                else -> display.label.ifBlank { item.toolName }
                            },
                            style = MaterialTheme.typography.labelMedium.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize),
                            color = if (failed) colors.error else colors.textSecondary,
                            maxLines = 1
                        )
                        StepTarget(display = display, onOpenFile = onOpenFile, modifier = Modifier.weight(1f, fill = false))
                    }
                }
                AnimatedVisibility(visible = expanded && output.isNotEmpty()) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = colors.sheetContainer,
                        contentColor = colors.text,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 8.dp)
                            .heightIn(max = 280.dp)
                    ) {
                        SelectionContainer {
                            Text(
                                text = output,
                                style = CodeTextStyle.copy(fontSize = MaterialTheme.typography.labelSmall.fontSize, lineHeight = MaterialTheme.typography.bodySmall.lineHeight),
                                softWrap = false,
                                modifier = Modifier
                                    .verticalScroll(rememberScrollState())
                                    .horizontalScroll(rememberScrollState())
                                    .padding(horizontal = 12.dp, vertical = 10.dp)
                            )
                        }
                    }
                }
            }
        }
    )
}

@Composable
private fun StepTarget(
    display: ToolDisplay,
    onOpenFile: (String) -> Unit,
    modifier: Modifier
) {
    val colors = OrchTheme.colors
    val filename = display.filename
    if (display.connector == null && filename != null) {
        val path = display.fullPath
        val clickable = display.opensArtifact && path != null
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            modifier = modifier
                .clip(RoundedCornerShape(8.dp))
                .then(if (clickable && path != null) Modifier.clickable(role = Role.Button) { onOpenFile(path) } else Modifier)
        ) {
            FileIcon(name = filename, size = 15.dp)
            Text(
                text = filename,
                style = MaterialTheme.typography.labelMedium.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize, fontWeight = FontWeight.Medium),
                color = colors.text,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false)
            )
            display.lineRange?.let {
                Spacer(Modifier.width(2.dp))
                Text(text = it, style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"), color = colors.textTertiary, maxLines = 1)
            }
        }
        return
    }
    val target = display.targetText?.replace(WorkWhitespace, " ") ?: return
    val mono = display.icon == ToolIcon.TERMINAL || display.connector != null
    Text(
        text = target,
        style = if (mono) CodeTextStyle.copy(fontSize = MaterialTheme.typography.labelMedium.fontSize) else MaterialTheme.typography.labelMedium.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize),
        color = colors.text,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier
    )
}
