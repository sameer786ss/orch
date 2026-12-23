package com.orch.app.ui.chat

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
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
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.WorkedItem
import com.orch.app.protocol.model.ToolDisplay
import com.orch.app.protocol.model.ToolIcon
import com.orch.app.protocol.model.WorkedToolCallStatus
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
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
    OrchBottomSheet(onDismiss = onDismiss) {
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
    docked: Boolean = false,
    onOpenFile: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val liveMs = rememberLiveDurationMs(row.live, row.startedAt, row.finishedAt, row.durationMs)
    val dur = formatDurationSeconds(liveMs, live = row.live)
    val stepCount = if (row.items.isNotEmpty()) "${row.items.size} ${if (row.items.size == 1) "step" else "steps"}" else null
    val title = when {
        row.live -> liveWorkStatus(row.items)
        row.stopped -> "Stopped"
        else -> "Activity"
    }
    val subtitle = when {
        row.live -> listOfNotNull(dur, stepCount).joinToString(" · ").ifEmpty { null }
        row.stopped -> listOfNotNull(dur, stepCount).joinToString(" · ").ifEmpty { null }
        else -> listOfNotNull(if (dur != null) "Worked for $dur" else "Worked", stepCount).joinToString(" · ")
    }
    val openFileFromSheet: (String) -> Unit = { path ->
        if (!docked) onDismiss()
        onOpenFile(path)
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        OrchSheetHeader(
            title = title,
            subtitle = subtitle,
            leading = if (row.live) {
                {
                    CircularProgressIndicator(
                        modifier = Modifier
                            .size(18.dp)
                            .semantics { contentDescription = "Running" },
                        strokeWidth = 2.dp
                    )
                }
            } else {
                null
            },
            onClose = onDismiss
        )
        val containerModifier = Modifier
            .fillMaxWidth()
            .then(
                when {
                    docked -> Modifier.weight(1f)
                    row.items.isEmpty() -> Modifier.heightIn(min = 160.dp)
                    else -> Modifier.heightIn(max = 520.dp)
                }
            )
        Box(modifier = containerModifier) {
            if (row.items.isEmpty()) {
                OrchEmptyMessage(text = "No steps recorded")
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(OrchDimens.ScreenPadding),
                    verticalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    items(row.items, key = { it.id }) { item ->
                        when (item) {
                            is WorkedItem.Thought -> ThinkingBlock(item)
                            is WorkedItem.ToolCall -> ToolRow(item, connectorIcons, openFileFromSheet)
                        }
                    }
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

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 32.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .then(
                    if (hasContent) {
                        Modifier.clickable(role = Role.Button) { toggled = !open }
                    } else {
                        Modifier
                    }
                )
                .padding(vertical = 4.dp)
        ) {
            if (active) {
                ActiveStatusRow(
                    label = label,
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
                    glyph = if (open) Codicons.ChevronDown else Codicons.ChevronRight,
                    contentDescription = if (open) "Collapse thinking" else "Expand thinking",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp,
                    autoMirror = !open
                )
            }
        }
        AnimatedVisibility(visible = open && hasContent) {
            SelectionContainer {
                Box(modifier = Modifier.padding(start = 12.dp, top = 4.dp, bottom = 4.dp)) {
                    ChatMarkdown(
                        text = item.text.trimStart('\n'),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        compact = true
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

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 32.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .then(
                    if (expandable) {
                        Modifier.clickable(role = Role.Button) { expanded = !expanded }
                    } else {
                        Modifier
                    }
                )
                .padding(vertical = 4.dp)
        ) {
            if (live) {
                ActiveStatusRow(
                    label = if (waitingApproval) "Waiting approval" else display.activeLabel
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
                    glyph = if (expanded) Codicons.ChevronDown else Codicons.ChevronRight,
                    contentDescription = if (expanded) "Collapse details" else "Expand details",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp,
                    autoMirror = !expanded
                )
            }
        }
        AnimatedVisibility(visible = expanded && expandable) {
            OutlinedCard(
                shape = MaterialTheme.shapes.small,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp, bottom = 4.dp)
            ) {
                SelectionContainer {
                    Text(
                        text = output,
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(10.dp)
                    )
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
    ToolIcon.TASKS -> Codicons.ClearAll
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
                text = target.replace(WorkWhitespace, " "),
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
