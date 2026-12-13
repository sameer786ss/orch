package com.orch.app.ui.chat

import android.net.Uri
import android.os.SystemClock
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CompactionRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.NoticeRow
import com.orch.app.chat.PendingRow
import com.orch.app.chat.QueuedRow
import com.orch.app.chat.TextRow
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.protocol.AttachmentViewDto
import com.orch.app.protocol.FileDiffDocumentDto
import com.orch.app.protocol.MessageItemView
import com.orch.app.protocol.ToolCallStatus
import com.orch.app.protocol.ToolDiffSummaryDto
import com.orch.app.protocol.ToolDisplayInfoDto
import com.orch.app.protocol.ToolIcon
import com.orch.app.ui.components.InlineDiffCard
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchCopyButton
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchError
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchShimmerText
import com.orch.app.ui.theme.OrchSuccess
import kotlinx.coroutines.delay
import java.io.File
import java.text.DateFormat
import java.util.Date
import java.util.Locale

@Composable
fun ChatRowView(
    row: ChatRow,
    workspaceUri: String,
    connectorIcons: Map<String, String> = emptyMap(),
    loadUpload: suspend (String, String) -> File?,
    loadDiff: suspend (String) -> FileDiffDocumentDto,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummaryDto) -> Unit,
    onLoadEarlier: () -> Unit
) {
    when (row) {
        is UserRow -> UserBubble(row, workspaceUri, loadUpload, onOpenFile)
        is QueuedRow -> QueuedBubble(row)
        is WorkRow -> WorkBlock(row, connectorIcons, loadDiff, onOpenFile, onOpenDiff)
        is TextRow -> ChatMarkdown(row.text, incremental = row.live)
        is PendingRow -> OrchShimmerText(row.label)
        is CompactionRow -> CompactionNotice(row)
        is NoticeRow -> OrchBanner(text = row.text, isError = row.isError)
        is CopyRow -> CopyAction(row.text, ts = row.ts)
        is EarlierRow -> EarlierButton(row.loading, row.failed, onLoadEarlier)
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
    workspaceUri: String,
    loadUpload: suspend (String, String) -> File?,
    onOpenFile: (String) -> Unit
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
                row.attachments.forEachIndexed { index, attachment ->
                    AttachmentChip(attachment, workspaceUri, row.previewUris.getOrNull(index), loadUpload, onOpenFile)
                }
            }
        }
        if (row.text.isNotBlank()) {
            val bubbleShape = MaterialTheme.shapes.large
            var expanded by rememberSaveable(row.key) { mutableStateOf(false) }
            var hasOverflow by remember(row.key, row.text) { mutableStateOf(false) }
            val chevronRotation by animateFloatAsState(
                targetValue = if (expanded) 180f else 0f,
                animationSpec = OrchMotion.SnappyFloat,
                label = "userPromptChevron"
            )
            Column(
                modifier = Modifier
                    .maxWidthFraction(0.85f, 460.dp)
                    .clip(bubbleShape)
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.88f))
                    .border(
                        border = OrchGlass.CardBorderHighlighted,
                        shape = bubbleShape
                    )
                    .animateContentSize(animationSpec = OrchMotion.GentleSize)
                    .padding(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV)
            ) {
                SelectionContainer {
                    Text(
                        text = row.text,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = if (expanded) Int.MAX_VALUE else USER_PROMPT_COLLAPSED_LINES,
                        overflow = TextOverflow.Ellipsis,
                        onTextLayout = { result ->
                            if (!expanded && result.hasVisualOverflow) {
                                hasOverflow = true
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
                            .heightIn(min = 34.dp)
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
private fun QueuedBubble(row: QueuedRow) {
    Column(
        verticalArrangement = Arrangement.spacedBy(4.dp),
        horizontalAlignment = Alignment.End,
        modifier = Modifier.fillMaxWidth()
    ) {
        if (row.text.isNotBlank()) {
            val bubbleShape = MaterialTheme.shapes.large
            Box(
                modifier = Modifier
                    .maxWidthFraction(0.85f, 460.dp)
                    .clip(bubbleShape)
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f))
                    .border(
                        border = OrchGlass.CardBorder,
                        shape = bubbleShape
                    )
                    .padding(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV)
            ) {
                Text(
                    text = row.text,
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.9f)
                )
            }
        }
        Text(
            text = "Queued",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant
        )
    }
}

@Composable
private fun AttachmentChip(
    attachment: AttachmentViewDto,
    workspaceUri: String,
    previewUri: String?,
    loadUpload: suspend (String, String) -> File?,
    onOpenFile: (String) -> Unit
) {
    val path = attachment.path
    val uploadKey = attachment.uploadKey
    val uploadFile by produceState<File?>(null, workspaceUri, uploadKey, attachment.isImage, previewUri) {
        value = if (previewUri == null && attachment.isImage && !uploadKey.isNullOrBlank()) {
            loadUpload(workspaceUri, uploadKey)
        } else {
            null
        }
    }
    val targetPath = when {
        !path.isNullOrBlank() -> path
        !uploadKey.isNullOrBlank() -> "upload://$uploadKey"
        !previewUri.isNullOrBlank() -> "$previewUri#name=${Uri.encode(attachment.name)}"
        else -> null
    }
    val openModifier = if (targetPath != null) {
        Modifier.clickable(role = Role.Button) { onOpenFile(targetPath) }
    } else {
        Modifier
    }
    val imageDescription = remember(attachment) {
        listOfNotNull(attachment.name, attachment.mime?.takeIf { it.isNotBlank() }).joinToString(", ")
    }
    val imageTileModifier = Modifier
        .size(72.dp)
        .clip(MaterialTheme.shapes.medium)
        .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.84f))
        .border(OrchGlass.CardBorder, MaterialTheme.shapes.medium)
        .then(openModifier)

    when {
        attachment.isImage && previewUri != null -> AsyncImage(
            model = previewUri,
            contentDescription = imageDescription,
            contentScale = ContentScale.Crop,
            modifier = imageTileModifier
        )
        attachment.isImage && !uploadKey.isNullOrBlank() -> {
            if (uploadFile != null) {
                AsyncImage(
                    model = uploadFile,
                    contentDescription = imageDescription,
                    contentScale = ContentScale.Crop,
                    modifier = imageTileModifier
                )
            } else {
                Box(modifier = imageTileModifier)
            }
        }
        else -> {
            val detailLabel = remember(attachment.mime) {
                attachment.mime
                    ?.substringAfter('/', "")
                    ?.substringBefore(';')
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() && it != "octet-stream" }
                    ?.uppercase(Locale.US)
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .clip(MaterialTheme.shapes.small)
                    .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.84f))
                    .border(OrchGlass.CardBorder, MaterialTheme.shapes.small)
                    .then(openModifier)
                    .padding(horizontal = 10.dp, vertical = 6.dp)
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

private fun liveWorkStatus(items: List<MessageItemView>): String {
    for (i in items.indices.reversed()) {
        val item = items[i]
        if (item is MessageItemView.ToolCall && item.status == ToolCallStatus.RUNNING) {
            val target = (item.display.filename ?: item.display.targetText ?: "")
                .replace(Whitespace, " ")
                .trim()
            return if (target.isNotEmpty()) "${item.display.activeLabel} $target" else item.display.activeLabel
        }
    }
    return "Working"
}

@Composable
private fun WorkBlock(
    row: WorkRow,
    connectorIcons: Map<String, String>,
    loadDiff: suspend (String) -> FileDiffDocumentDto,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummaryDto) -> Unit
) {
    var toggled by rememberSaveable(row.key, row.live) { mutableStateOf<Boolean?>(null) }
    val open = toggled ?: row.live
    val liveMs = rememberLiveDurationMs(row.live, row.durationMs)
    val dur = formatDurationSeconds(liveMs, live = row.live)
    val title = when {
        row.live -> {
            val status = liveWorkStatus(row.items)
            if (dur != null) "$status · $dur" else status
        }
        row.stopped -> if (dur != null) "Stopped · $dur" else "Stopped"
        else -> if (dur != null) "Worked for $dur" else "Worked"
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
                .heightIn(min = 32.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .then(
                    if (hasItems) {
                        Modifier.clickable(role = Role.Button) { toggled = !open }
                    } else {
                        Modifier
                    }
                )
                .padding(vertical = 4.dp)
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
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier
                    .padding(start = 6.dp, top = 4.dp, bottom = 4.dp)
                    .drawBehind {
                        drawLine(
                            color = dividerColor,
                            start = Offset(0f, 0f),
                            end = Offset(0f, size.height),
                            strokeWidth = 1.dp.toPx()
                        )
                    }
                    .padding(start = 12.dp)
            ) {
                row.items.forEach { item ->
                    when (item) {
                        is MessageItemView.Reasoning -> ThinkingBlock(item)
                        is MessageItemView.ToolCall -> ToolRow(item, connectorIcons, loadDiff, onOpenFile, onOpenDiff)
                        else -> Unit
                    }
                }
            }
        }
    }
}

@Composable
private fun ThinkingBlock(item: MessageItemView.Reasoning) {
    var toggled by rememberSaveable(item.id, item.active) { mutableStateOf<Boolean?>(null) }
    val open = toggled ?: item.active
    val liveMs = rememberLiveDurationMs(item.active, item.durationMs)
    val dur = formatDurationSeconds(liveMs, live = item.active)
    val label = if (item.active) {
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
                .heightIn(min = 32.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .clickable(role = Role.Button) { toggled = !open }
                .padding(vertical = 4.dp)
        ) {
            if (item.active) {
                OrchShimmerText(label)
            } else {
                Text(
                    text = label,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        fontWeight = FontWeight.Medium,
                        fontFeatureSettings = "tnum"
                    ),
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            Codicon(
                glyph = Codicons.ChevronRight,
                contentDescription = if (open) "Collapse thinking" else "Expand thinking",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 15.dp,
                autoMirror = true,
                modifier = Modifier.rotate(chevronRotation)
            )
        }
        AnimatedVisibility(
            visible = open,
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit
        ) {
            Box(
                modifier = Modifier
                    .padding(start = 12.dp, top = 4.dp, bottom = 4.dp)
                    .heightIn(max = 260.dp)
                    .verticalScroll(rememberScrollState())
            ) {
                ChatMarkdown(
                    text = if (item.active) item.text.trimStart('\n') else item.text.trim(),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    compact = true,
                    incremental = item.active
                )
            }
        }
    }
}

@Composable
private fun ToolRow(
    item: MessageItemView.ToolCall,
    connectorIcons: Map<String, String>,
    loadDiff: suspend (String) -> FileDiffDocumentDto,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummaryDto) -> Unit
) {
    var expanded by rememberSaveable(item.id) { mutableStateOf(false) }
    val output = item.output?.trim().orEmpty()
    val diff = item.diff
    val expandable = output.isNotEmpty() || diff != null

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
            if (item.status == ToolCallStatus.RUNNING) {
                OrchShimmerText(
                    text = item.display.activeLabel,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium)
                )
            } else {
                Text(
                    text = item.display.label,
                    style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
            ToolTarget(item.display, connectorIcons, onOpenFile, Modifier.weight(1f, fill = false))
            if (item.status == ToolCallStatus.ERROR) {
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
                if (diff != null) {
                    InlineDiffCard(
                        summary = diff,
                        loadDiff = loadDiff,
                        onOpenFullDiff = onOpenDiff
                    )
                }
                if (output.isNotEmpty() && (diff == null || item.status == ToolCallStatus.ERROR)) {
                    Text(
                        text = output,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 220.dp)
                            .clip(MaterialTheme.shapes.small)
                            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.85f))
                            .border(OrchGlass.CardBorder, MaterialTheme.shapes.small)
                            .verticalScroll(rememberScrollState())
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
    ToolIcon.ZAP_OFF -> Codicons.Flame
    ToolIcon.FOLDER -> Codicons.Folder
    ToolIcon.FILE -> Codicons.File
}

@Composable
private fun ToolTarget(
    display: ToolDisplayInfoDto,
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
private fun FileTag(display: ToolDisplayInfoDto, filename: String, onOpenFile: (String) -> Unit, modifier: Modifier) {
    val path = display.fullPath
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        modifier = modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .then(
                if (display.opensArtifact && path != null) {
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
        display.addedLines?.takeIf { it > 0L }?.let {
            Text("+$it", style = metricStyle, color = OrchSuccess)
        }
        display.removedLines?.takeIf { it > 0L }?.let {
            Text("-$it", style = metricStyle, color = OrchError)
        }
    }
}

@Composable
private fun CompactionNotice(row: CompactionRow) {
    Text(
        text = if (row.originalMessageCount > 0) "Compacted ${row.originalMessageCount} messages" else "Context compacted",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(vertical = 4.dp)
    )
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
    val timeText = remember(ts) { formatMessageTime(ts) }
    val hasCopy = text.isNotBlank()
    if (!hasCopy && timeText == null) return

    val edgeOffset = if (hasCopy) {
        if (alignEnd) 16.dp else (-16).dp
    } else {
        0.dp
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(
            space = 2.dp,
            alignment = if (alignEnd) Alignment.End else Alignment.Start
        ),
        modifier = Modifier
            .fillMaxWidth()
            .offset(x = edgeOffset)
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
                iconSize = 16.dp,
                buttonSize = 32.dp,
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

@Composable
private fun EarlierButton(loading: Boolean, failed: Boolean, onLoad: () -> Unit) {
    Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
        if (loading) {
            CircularProgressIndicator(
                modifier = Modifier.size(20.dp),
                strokeWidth = 2.dp,
                color = MaterialTheme.colorScheme.primary
            )
        } else {
            TextButton(onClick = onLoad) {
                Text(
                    text = if (failed) "Couldn't load. Tap to retry" else "Load earlier messages",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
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
private fun rememberLiveDurationMs(active: Boolean, durationMs: Long?): Long? {
    var liveMs by remember { mutableStateOf(durationMs) }
    LaunchedEffect(active, durationMs) {
        if (!active) {
            liveMs = durationMs
            return@LaunchedEffect
        }
        val baseMs = (durationMs ?: 0L).coerceAtLeast(0L)
        val anchor = SystemClock.elapsedRealtime()
        liveMs = baseMs
        while (true) {
            delay(500L)
            liveMs = baseMs + (SystemClock.elapsedRealtime() - anchor).coerceAtLeast(0L)
        }
    }
    return if (active) liveMs else durationMs
}
