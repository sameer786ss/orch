package com.orch.app.ui.components

import android.content.ClipData
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.orch.app.data.toApiError
import com.orch.app.protocol.DiffChangeKind
import com.orch.app.protocol.DiffLine
import com.orch.app.protocol.DiffLineKind
import com.orch.app.protocol.FileDiffDocument
import com.orch.app.protocol.ToolDiffSummary
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchAdded
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchMonoBody
import com.orch.app.ui.theme.OrchMonoLabel
import com.orch.app.ui.theme.OrchRemoved
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val MAX_INLINE_PREVIEW_LINES = 80
private val AddedRowBg = OrchAdded.copy(alpha = 0.13f)
private val RemovedRowBg = OrchRemoved.copy(alpha = 0.13f)
private val ModifiedBadgeColor = Color(0xFF4A9EFF)

fun diffChangeLabel(kind: DiffChangeKind): String = when (kind) {
    DiffChangeKind.CREATED -> "Created"
    DiffChangeKind.DELETED -> "Deleted"
    DiffChangeKind.MODIFIED -> "Modified"
}

fun formatUnifiedPatch(doc: FileDiffDocument): String {
    val oldHeader = if (doc.changeKind == DiffChangeKind.CREATED) "/dev/null" else "a/${doc.path}"
    val newHeader = if (doc.changeKind == DiffChangeKind.DELETED) "/dev/null" else "b/${doc.path}"
    return buildString {
        append("--- ").append(oldHeader).append('\n')
        append("+++ ").append(newHeader)
        for (hunk in doc.hunks) {
            append('\n').append(hunk.header)
            for (line in hunk.lines) {
                val prefix = when (line.kind) {
                    DiffLineKind.ADD -> '+'
                    DiffLineKind.REMOVE -> '-'
                    DiffLineKind.CONTEXT -> ' '
                }
                append('\n').append(prefix).append(line.text)
            }
        }
    }
}

private sealed interface InlineDiffLoad {
    data object Loading : InlineDiffLoad
    data class Ready(val document: FileDiffDocument) : InlineDiffLoad
    data class Failed(val message: String) : InlineDiffLoad
}

private sealed interface PreviewEntry {
    data class Hunk(val header: String) : PreviewEntry
    data class Line(val line: DiffLine, val highlightIndex: Int) : PreviewEntry
}

private data class InlinePreviewData(
    val entries: List<PreviewEntry>,
    val rawCode: String,
    val totalLines: Int,
    val clipped: Boolean,
    val gutterWidth: Dp
)

private fun buildInlinePreview(doc: FileDiffDocument): InlinePreviewData {
    val entries = ArrayList<PreviewEntry>()
    val codeLines = ArrayList<String>()
    var totalLines = 0
    var shownLines = 0
    var clipped = false
    var maxLineNo = 1u

    for (hunk in doc.hunks) {
        maxLineNo = maxOf(maxLineNo, hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines)
        totalLines += hunk.lines.size
        if (clipped) continue
        entries += PreviewEntry.Hunk(hunk.header)
        for (line in hunk.lines) {
            if (shownLines >= MAX_INLINE_PREVIEW_LINES) {
                clipped = true
                break
            }
            val idx = codeLines.size
            codeLines += line.text
            entries += PreviewEntry.Line(line, idx)
            shownLines += 1
        }
    }

    val digits = maxLineNo.toString().length.coerceAtLeast(2)
    return InlinePreviewData(
        entries = entries,
        rawCode = codeLines.joinToString("\n"),
        totalLines = totalLines,
        clipped = clipped,
        gutterWidth = (digits * 8 + 8).dp
    )
}

@Composable
fun InlineDiffCard(
    summary: ToolDiffSummary,
    loadDiff: suspend (String) -> FileDiffDocument,
    onOpenFullDiff: (ToolDiffSummary) -> Unit,
    modifier: Modifier = Modifier
) {
    var retryKey by remember(summary.blobId) { mutableIntStateOf(0) }
    val state by produceState<InlineDiffLoad>(InlineDiffLoad.Loading, summary.blobId, retryKey) {
        value = InlineDiffLoad.Loading
        value = try {
            InlineDiffLoad.Ready(loadDiff(summary.blobId))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Throwable) {
            InlineDiffLoad.Failed(failure.toApiError().message)
        }
    }

    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember(summary.blobId) { mutableStateOf(false) }
    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }

    val shape = MaterialTheme.shapes.small
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(MaterialTheme.colorScheme.background)
            .border(1.dp, MaterialTheme.colorScheme.outline, shape)
            .testTag("inline_diff_card")
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceVariant)
                .padding(start = 10.dp, end = 4.dp, top = 2.dp, bottom = 2.dp)
        ) {
            ChangeKindPill(summary.changeKind)
            DiffStatCounts(summary.addedLines, summary.removedLines)
            Spacer(Modifier.weight(1f))
            val readyDoc = (state as? InlineDiffLoad.Ready)?.document
            if (readyDoc != null) {
                IconButton(
                    onClick = {
                        val patch = formatUnifiedPatch(readyDoc)
                        scope.launch {
                            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(summary.path, patch)))
                            copied = true
                        }
                    },
                    modifier = Modifier
                        .minimumInteractiveComponentSize()
                        .testTag("inline_diff_copy_button")
                ) {
                    Codicon(
                        glyph = if (copied) Codicons.Check else Codicons.Copy,
                        contentDescription = if (copied) "Copied patch" else "Copy patch",
                        tint = if (copied) OrchAdded else MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 16.dp
                    )
                }
            }
            IconButton(
                onClick = { onOpenFullDiff(summary) },
                modifier = Modifier
                    .minimumInteractiveComponentSize()
                    .testTag("inline_diff_expand_button")
            ) {
                Codicon(
                    glyph = Codicons.ScreenFull,
                    contentDescription = "Open full diff",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 16.dp
                )
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outline)

        when (val current = state) {
            InlineDiffLoad.Loading -> {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.padding(12.dp)
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(14.dp),
                        strokeWidth = 1.5.dp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                    Text(
                        text = "Loading diff…",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                }
            }
            is InlineDiffLoad.Failed -> {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                ) {
                    Text(
                        text = current.message,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(
                        onClick = { retryKey += 1 },
                        modifier = Modifier.testTag("inline_diff_retry_button")
                    ) {
                        Text("Retry", style = MaterialTheme.typography.labelLarge)
                    }
                }
            }
            is InlineDiffLoad.Ready -> {
                val doc = current.document
                val preview = remember(doc) { buildInlinePreview(doc) }
                val highlighted by produceState<List<AnnotatedString>?>(null, preview.rawCode, summary.path) {
                    value = if (preview.rawCode.isEmpty()) {
                        emptyList()
                    } else {
                        withContext(Dispatchers.Default) {
                            highlightCodeLines(preview.rawCode, summary.path)
                        }
                    }
                }

                if (doc.truncated) {
                    DiffTruncationBanner()
                }
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 280.dp)
                        .verticalScroll(rememberScrollState())
                        .horizontalScroll(rememberScrollState())
                ) {
                    preview.entries.forEach { entry ->
                        when (entry) {
                            is PreviewEntry.Hunk -> DiffHunkHeaderRow(entry.header)
                            is PreviewEntry.Line -> DiffCodeRow(
                                line = entry.line,
                                highlighted = highlighted?.getOrNull(entry.highlightIndex),
                                gutterWidth = preview.gutterWidth,
                                softWrap = false
                            )
                        }
                    }
                }
                if (preview.clipped || doc.truncated) {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outline)
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.surfaceVariant)
                            .clickable { onOpenFullDiff(summary) }
                            .minimumInteractiveComponentSize()
                            .padding(horizontal = 12.dp, vertical = 8.dp)
                            .testTag("inline_diff_open_full_footer")
                    ) {
                        Codicon(
                            glyph = Codicons.Diff,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            size = 14.dp
                        )
                        Text(
                            text = if (preview.clipped) {
                                "Open full diff (${preview.totalLines} lines)"
                            } else {
                                "Open full diff"
                            },
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DiffArtifactView(
    document: FileDiffDocument,
    summary: ToolDiffSummary,
    onOpenFile: (String) -> Unit
) {
    var wrapLines by rememberSaveable(summary.blobId) { mutableStateOf(true) }
    val allCode = remember(document) {
        buildList {
            for (hunk in document.hunks) {
                for (line in hunk.lines) add(line.text)
            }
        }
    }
    val hunkOffsets = remember(document) {
        val offsets = IntArray(document.hunks.size)
        var cursor = 0
        document.hunks.forEachIndexed { idx, hunk ->
            offsets[idx] = cursor
            cursor += hunk.lines.size
        }
        offsets
    }
    val gutterWidth = remember(document) {
        var maxLine = 1u
        for (hunk in document.hunks) {
            maxLine = maxOf(maxLine, hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines)
        }
        val digits = maxLine.toString().length.coerceAtLeast(2)
        (digits * 8 + 8).dp
    }
    val highlighted by produceState<List<AnnotatedString>?>(null, document, summary.path) {
        value = if (allCode.isEmpty() || allCode.size > 5000) {
            null
        } else {
            withContext(Dispatchers.Default) {
                highlightCodeLines(allCode.joinToString("\n"), summary.path)
            }
        }
    }
    val horizontalScroll = rememberScrollState()

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
        ) {
            ChangeKindPill(document.changeKind)
            DiffStatCounts(document.addedLines, document.removedLines)
            Spacer(Modifier.weight(1f))
            OrchActionChip(
                label = if (wrapLines) "Wrap" else "Scroll",
                selected = wrapLines,
                onClick = { wrapLines = !wrapLines },
                modifier = Modifier.testTag("diff_wrap_toggle")
            )
            if (document.changeKind != DiffChangeKind.DELETED) {
                OrchActionChip(
                    label = "File",
                    selected = false,
                    onClick = { onOpenFile(summary.path) },
                    modifier = Modifier.testTag("diff_open_file_button")
                )
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outline)
        if (document.truncated) {
            DiffTruncationBanner()
        }

        SelectionContainer {
            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.background)
                    .navigationBarsPadding()
                    .testTag("diff_artifact_list"),
                contentPadding = PaddingValues(bottom = 16.dp)
            ) {
                document.hunks.forEachIndexed { hunkIdx, hunk ->
                    stickyHeader(key = "hunk-$hunkIdx") {
                        DiffHunkHeaderRow(hunk.header)
                    }
                    val baseOffset = hunkOffsets[hunkIdx]
                    itemsIndexed(
                        items = hunk.lines,
                        key = { lineIdx, _ -> "line-$hunkIdx-$lineIdx" }
                    ) { lineIdx, line ->
                        val rowModifier = if (wrapLines) {
                            Modifier.fillMaxWidth()
                        } else {
                            Modifier
                                .fillMaxWidth()
                                .horizontalScroll(horizontalScroll)
                        }
                        DiffCodeRow(
                            line = line,
                            highlighted = highlighted?.getOrNull(baseOffset + lineIdx),
                            gutterWidth = gutterWidth,
                            softWrap = wrapLines,
                            modifier = rowModifier
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ChangeKindPill(kind: DiffChangeKind) {
    val fg = when (kind) {
        DiffChangeKind.CREATED -> OrchAdded
        DiffChangeKind.DELETED -> OrchRemoved
        DiffChangeKind.MODIFIED -> ModifiedBadgeColor
    }
    Text(
        text = diffChangeLabel(kind),
        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
        color = fg,
        modifier = Modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .background(fg.copy(alpha = 0.14f))
            .padding(horizontal = 6.dp, vertical = 2.dp)
    )
}

@Composable
private fun DiffStatCounts(added: UInt, removed: UInt) {
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        if (added > 0u) {
            Text(
                text = "+$added",
                style = OrchMonoLabel.copy(fontFeatureSettings = "tnum"),
                color = OrchAdded
            )
        }
        if (removed > 0u) {
            Text(
                text = "-$removed",
                style = OrchMonoLabel.copy(fontFeatureSettings = "tnum"),
                color = OrchRemoved
            )
        }
    }
}

@Composable
private fun DiffTruncationBanner() {
    OrchBanner(
        text = "Diff payload truncated for size; line totals reflect the full edit.",
        isError = false,
        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
    )
}

@Composable
private fun DiffHunkHeaderRow(header: String) {
    Text(
        text = header,
        style = OrchMonoLabel.copy(fontFeatureSettings = "tnum"),
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(horizontal = 10.dp, vertical = 4.dp)
    )
}

@Composable
private fun DiffCodeRow(
    line: DiffLine,
    highlighted: AnnotatedString?,
    gutterWidth: Dp,
    softWrap: Boolean,
    modifier: Modifier = Modifier
) {
    val bg = when (line.kind) {
        DiffLineKind.ADD -> AddedRowBg
        DiffLineKind.REMOVE -> RemovedRowBg
        DiffLineKind.CONTEXT -> Color.Transparent
    }
    val sign = when (line.kind) {
        DiffLineKind.ADD -> "+"
        DiffLineKind.REMOVE -> "-"
        DiffLineKind.CONTEXT -> " "
    }
    val signColor = when (line.kind) {
        DiffLineKind.ADD -> OrchAdded
        DiffLineKind.REMOVE -> OrchRemoved
        DiffLineKind.CONTEXT -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
    }
    val gutterStyle = OrchMonoBody.copy(fontFeatureSettings = "tnum")
    val gutterColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
    val content = highlighted ?: AnnotatedString(line.text)

    Row(
        modifier = modifier
            .background(bg)
            .padding(vertical = 1.dp, horizontal = 4.dp)
    ) {
        Text(
            text = line.oldLine?.toString() ?: "",
            style = gutterStyle,
            color = gutterColor,
            textAlign = TextAlign.End,
            maxLines = 1,
            modifier = Modifier.width(gutterWidth)
        )
        Text(
            text = line.newLine?.toString() ?: "",
            style = gutterStyle,
            color = gutterColor,
            textAlign = TextAlign.End,
            maxLines = 1,
            modifier = Modifier.width(gutterWidth)
        )
        Text(
            text = sign,
            style = OrchMonoBody.copy(
                fontWeight = if (line.kind == DiffLineKind.CONTEXT) FontWeight.Normal else FontWeight.SemiBold
            ),
            color = signColor,
            textAlign = TextAlign.Center,
            maxLines = 1,
            modifier = Modifier.width(18.dp)
        )
        Text(
            text = if (content.isEmpty()) AnnotatedString(" ") else content,
            style = OrchMonoBody,
            color = MaterialTheme.colorScheme.onSurface,
            softWrap = softWrap,
            modifier = if (softWrap) Modifier.weight(1f).padding(end = 8.dp) else Modifier.padding(end = 12.dp)
        )
    }
}
