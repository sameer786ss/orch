package com.orch.app.ui.chat

import android.content.ClipData
import android.net.Uri
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.chat.ChatRow
import com.orch.app.chat.CompactionRow
import com.orch.app.chat.CopyRow
import com.orch.app.chat.EarlierRow
import com.orch.app.chat.NoticeRow
import com.orch.app.chat.PendingRow
import com.orch.app.chat.TextRow
import com.orch.app.chat.UserRow
import com.orch.app.chat.WorkRow
import com.orch.app.ui.components.InlineDiffCard
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.theme.OrchAdded
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchMonoBody
import com.orch.app.ui.theme.OrchMonoLabel
import com.orch.app.ui.theme.OrchMotion
import com.orch.app.ui.theme.OrchPulsingDot
import com.orch.app.ui.theme.OrchRemoved
import com.orch.app.ui.theme.OrchRunningPulse
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import com.orch.app.protocol.AttachmentView
import com.orch.app.protocol.FileDiffDocument
import com.orch.app.protocol.MessageItemView
import com.orch.app.protocol.ToolDiffSummary
import com.orch.app.protocol.ToolDisplayInfo
import com.orch.app.protocol.ToolIcon
import com.orch.app.protocol.ToolStatus
import java.io.File
import java.text.DateFormat
import java.util.Date

@Composable
fun ChatRowView(
    row: ChatRow,
    connectorIcons: Map<String, String> = emptyMap(),
    loadBlob: suspend (String) -> File?,
    loadDiff: suspend (String) -> FileDiffDocument,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummary) -> Unit,
    onLoadEarlier: () -> Unit
) {
    when (row) {
        is UserRow -> UserBubble(row, loadBlob, onOpenFile)
        is WorkRow -> WorkBlock(row, connectorIcons, loadDiff, onOpenFile, onOpenDiff)
        is TextRow -> ChatMarkdown(row.text, incremental = row.live)
        is PendingRow -> StatusLabel(row.label)
        is CompactionRow -> CompactionNotice(row)
        is NoticeRow -> OrchBanner(text = row.text, isError = row.isError)
        is CopyRow -> CopyAction(row.text, ts = row.ts)
        is EarlierRow -> EarlierButton(row.loading, row.failed, onLoadEarlier)
    }
}

private val Whitespace = Regex("\\s+")

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UserBubble(
    row: UserRow,
    loadBlob: suspend (String) -> File?,
    onOpenFile: (String) -> Unit
) {
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val bubbleMaxWidth = (maxWidth * 0.85f).coerceAtMost(460.dp)
        Column(
            verticalArrangement = Arrangement.spacedBy(6.dp),
            horizontalAlignment = Alignment.End,
            modifier = Modifier.fillMaxWidth()
        ) {
            if (row.attachments.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap, Alignment.End),
                    verticalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = if (row.text.isNotBlank()) 2.dp else 0.dp)
                ) {
                    row.attachments.forEachIndexed { index, attachment ->
                        AttachmentChip(attachment, row.previewUris.getOrNull(index), loadBlob, onOpenFile)
                    }
                }
            }
            if (row.text.isNotBlank()) {
                val bubbleShape = MaterialTheme.shapes.large
                SelectionContainer {
                    Text(
                        text = row.text,
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier
                            .widthIn(max = bubbleMaxWidth)
                            .clip(bubbleShape)
                            .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.88f))
                            .border(
                                border = OrchGlass.specularBorder(topAlpha = 0.20f, bottomAlpha = 0.05f),
                                shape = bubbleShape
                            )
                            .padding(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV)
                    )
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
}

@Composable
private fun AttachmentChip(
    attachment: AttachmentView,
    previewUri: String?,
    loadBlob: suspend (String) -> File?,
    onOpenFile: (String) -> Unit
) {
    val path = attachment.path
    val blobId = attachment.blobId
    val blobFile by produceState<File?>(null, blobId, attachment.isImage, previewUri) {
        value = if (previewUri == null && attachment.isImage && !blobId.isNullOrBlank()) {
            loadBlob(blobId)
        } else {
            null
        }
    }
    val targetPath = when {
        !path.isNullOrBlank() -> path
        !blobId.isNullOrBlank() -> "blob://$blobId/${Uri.encode(attachment.name)}"
        !previewUri.isNullOrBlank() -> "$previewUri#name=${Uri.encode(attachment.name)}"
        else -> null
    }
    val openModifier = if (targetPath != null) Modifier.clickable { onOpenFile(targetPath) } else Modifier
    val imageTileModifier = Modifier
        .size(72.dp)
        .clip(MaterialTheme.shapes.medium)
        .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.84f))
        .border(OrchGlass.cardBorder(), MaterialTheme.shapes.medium)
        .then(openModifier)

    when {
        attachment.isImage && previewUri != null -> AsyncImage(
            model = previewUri,
            contentDescription = attachment.name,
            contentScale = ContentScale.Crop,
            modifier = imageTileModifier
        )
        attachment.isImage && !blobId.isNullOrBlank() -> {
            if (blobFile != null) {
                AsyncImage(
                    model = blobFile,
                    contentDescription = attachment.name,
                    contentScale = ContentScale.Crop,
                    modifier = imageTileModifier
                )
            } else {
                Box(modifier = imageTileModifier)
            }
        }
        else -> Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .clip(MaterialTheme.shapes.small)
                .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.84f))
                .border(OrchGlass.cardBorder(), MaterialTheme.shapes.small)
                .then(openModifier)
                .padding(horizontal = 10.dp, vertical = 6.dp)
        ) {
            FileIcon(
                name = attachment.name,
                size = 15.dp
            )
            Text(
                text = attachment.name,
                style = OrchMonoLabel,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 200.dp)
            )
        }
    }
}

private fun liveWorkStatus(items: List<MessageItemView>): String {
    for (i in items.indices.reversed()) {
        val item = items[i]
        if (item is MessageItemView.ToolCall && item.status == ToolStatus.RUNNING) {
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
    loadDiff: suspend (String) -> FileDiffDocument,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummary) -> Unit
) {
    var toggled by rememberSaveable(row.key, row.live) { mutableStateOf<Boolean?>(null) }
    val open = toggled ?: row.live
    val liveMs = rememberLiveDurationMs(row.live, row.durationMs)
    val dur = formatDurationSeconds(liveMs)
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

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .heightIn(min = 28.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .clickable { toggled = !open }
                .padding(vertical = 4.dp, horizontal = 2.dp)
        ) {
            if (row.live) {
                StatusLabel(title)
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
            Codicon(
                glyph = Codicons.ChevronRight,
                contentDescription = if (open) "Collapse details" else "Expand details",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                size = 15.dp,
                modifier = Modifier.rotate(chevronRotation)
            )
        }
        AnimatedVisibility(
            visible = open,
            enter = OrchMotion.DisclosureEnter,
            exit = OrchMotion.DisclosureExit
        ) {
            Column(
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.padding(start = 14.dp, top = 6.dp, bottom = 4.dp)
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
private fun StatusLabel(text: String) {
    val transition = rememberInfiniteTransition(label = "shimmer")
    val progress = transition.animateFloat(
        initialValue = -0.5f,
        targetValue = 1.5f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1400, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "shimmerProgress"
    )
    val baseColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
    val highlightColor = MaterialTheme.colorScheme.onSurface
    val shimmerColors = remember(baseColor, highlightColor) { listOf(baseColor, highlightColor, baseColor) }
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium.copy(
            fontWeight = FontWeight.Medium,
            fontFeatureSettings = "tnum"
        ),
        color = baseColor,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
            .drawWithContent {
                drawContent()
                val widthPx = size.width.coerceAtLeast(1f)
                val bandWidth = (widthPx * 0.45f).coerceAtLeast(80f)
                val centerX = progress.value * widthPx
                drawRect(
                    brush = Brush.linearGradient(
                        colors = shimmerColors,
                        start = Offset(centerX - bandWidth, 0f),
                        end = Offset(centerX + bandWidth, 0f)
                    ),
                    blendMode = BlendMode.SrcAtop
                )
            }
    )
}

@Composable
private fun ThinkingBlock(item: MessageItemView.Reasoning) {
    var toggled by rememberSaveable(item.id, item.active) { mutableStateOf<Boolean?>(null) }
    val open = toggled ?: item.active
    val liveMs = rememberLiveDurationMs(item.active, item.durationMs)
    val dur = formatDurationSeconds(liveMs)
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
                .heightIn(min = 28.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .clickable { toggled = !open }
                .padding(vertical = 3.dp, horizontal = 2.dp)
        ) {
            if (item.active) {
                StatusLabel(label)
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
                    .padding(start = 14.dp, top = 4.dp, bottom = 4.dp)
                    .heightIn(max = 260.dp)
                    .verticalScroll(rememberScrollState())
            ) {
                ChatMarkdown(
                    text = item.text.trim(),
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
    loadDiff: suspend (String) -> FileDiffDocument,
    onOpenFile: (String) -> Unit,
    onOpenDiff: (ToolDiffSummary) -> Unit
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
                .heightIn(min = 28.dp)
                .clip(MaterialTheme.shapes.extraSmall)
                .then(if (expandable) Modifier.clickable { expanded = !expanded } else Modifier)
                .padding(vertical = 3.dp, horizontal = 2.dp)
        ) {
            Text(
                text = if (item.status == ToolStatus.RUNNING) item.display.activeLabel else item.display.label,
                style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
            ToolTarget(item.display, connectorIcons, onOpenFile, Modifier.weight(1f, fill = false))
            when {
                item.status == ToolStatus.RUNNING -> OrchPulsingDot(
                    color = OrchRunningPulse,
                    size = 7.dp
                )
                item.status == ToolStatus.ERROR -> Codicon(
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
                    .padding(top = 6.dp, bottom = 4.dp)
            ) {
                if (diff != null) {
                    InlineDiffCard(
                        summary = diff,
                        loadDiff = loadDiff,
                        onOpenFullDiff = onOpenDiff
                    )
                }
                if (output.isNotEmpty() && (diff == null || item.status == ToolStatus.ERROR)) {
                    Text(
                        text = output,
                        style = OrchMonoBody,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 220.dp)
                            .clip(MaterialTheme.shapes.small)
                            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.85f))
                            .border(OrchGlass.cardBorder(), MaterialTheme.shapes.small)
                            .verticalScroll(rememberScrollState())
                            .padding(10.dp)
                    )
                }
            }
        }
    }
}

private fun ToolIcon.codiconGlyph(): String = when (this) {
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
    display: ToolDisplayInfo,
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
    val connectorIconUrl = display.connector?.lowercase()?.let { connectorIcons[it] }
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
                glyph = display.icon.codiconGlyph(),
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
private fun FileTag(display: ToolDisplayInfo, filename: String, onOpenFile: (String) -> Unit, modifier: Modifier) {
    val path = display.fullPath
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        modifier = modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .then(if (display.opensArtifact && path != null) Modifier.clickable { onOpenFile(path) } else Modifier)
            .padding(horizontal = 2.dp, vertical = 1.dp)
    ) {
        FileIcon(
            name = filename,
            size = 14.dp
        )
        Text(
            text = filename,
            style = OrchMonoLabel,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false)
        )
        display.lineRange?.let {
            Text(it, style = OrchMonoLabel, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        display.addedLines?.takeIf { it > 0u }?.let {
            Text("+$it", style = OrchMonoLabel, color = OrchAdded)
        }
        display.removedLines?.takeIf { it > 0u }?.let {
            Text("-$it", style = OrchMonoLabel, color = OrchRemoved)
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

    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier
            .height(32.dp)
            .offset(x = if (!hasCopy) 0.dp else if (alignEnd) 8.dp else (-8).dp)
    ) {
        if (alignEnd && timeText != null) {
            Text(
                text = timeText,
                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        if (hasCopy) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(32.dp)
                    .clip(MaterialTheme.shapes.small)
                    .clickable {
                        scope.launch {
                            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(clipLabel, text)))
                            copied = true
                        }
                    }
            ) {
                Codicon(
                    glyph = if (copied) Codicons.Check else Codicons.Copy,
                    contentDescription = if (copied) "Copied" else contentDescription,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 16.dp
                )
            }
        }
        if (!alignEnd && timeText != null) {
            Text(
                text = timeText,
                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                color = MaterialTheme.colorScheme.onSurfaceVariant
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
                color = MaterialTheme.colorScheme.onSurfaceVariant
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

