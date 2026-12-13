package com.orch.app.ui.components

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.DiffChangeKind
import com.orch.app.protocol.DiffLineDto
import com.orch.app.protocol.DiffLineKind
import com.orch.app.protocol.FileDiffDocumentDto
import com.orch.app.protocol.ToolDiffSummaryDto
import com.orch.app.protocol.toApiError
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchError
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchSuccess
import com.orch.app.ui.theme.OrchTheme
import dev.snipme.highlights.Highlights
import dev.snipme.highlights.model.BoldHighlight
import dev.snipme.highlights.model.CodeHighlight
import dev.snipme.highlights.model.ColorHighlight
import dev.snipme.highlights.model.SyntaxLanguage
import dev.snipme.highlights.model.SyntaxThemes
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val MAX_INLINE_PREVIEW_LINES = 80
private val AddedRowBg = OrchSuccess.copy(alpha = 0.13f)
private val RemovedRowBg = OrchError.copy(alpha = 0.13f)

private fun resolveSyntaxLanguage(langOrFile: String?): SyntaxLanguage {
    val raw = langOrFile?.trim()?.lowercase()?.ifEmpty { null } ?: return SyntaxLanguage.DEFAULT
    val token = raw.substringAfterLast('/').substringAfterLast('.')
    return when (token) {
        "kt", "kts", "kotlin" -> SyntaxLanguage.KOTLIN
        "ts", "tsx", "mts", "cts", "typescript" -> SyntaxLanguage.TYPESCRIPT
        "js", "jsx", "mjs", "cjs", "javascript" -> SyntaxLanguage.JAVASCRIPT
        "py", "pyw", "python" -> SyntaxLanguage.PYTHON
        "java" -> SyntaxLanguage.JAVA
        "go", "golang" -> SyntaxLanguage.GO
        "sh", "bash", "zsh", "shell" -> SyntaxLanguage.SHELL
        "c", "h" -> SyntaxLanguage.C
        "cpp", "cc", "cxx", "hpp" -> SyntaxLanguage.CPP
        "rb", "ruby" -> SyntaxLanguage.RUBY
        "swift" -> SyntaxLanguage.SWIFT
        "php" -> SyntaxLanguage.PHP
        "cs", "csharp" -> SyntaxLanguage.CSHARP
        "dart" -> SyntaxLanguage.DART
        "pl", "perl" -> SyntaxLanguage.PERL
        "rs", "rust" -> SyntaxLanguage.RUST
        else -> SyntaxLanguage.getByName(token) ?: SyntaxLanguage.DEFAULT
    }
}

private fun computeCodeHighlights(code: String, languageOrPath: String?): List<CodeHighlight> {
    if (code.isEmpty()) return emptyList()
    return Highlights.Builder()
        .code(code)
        .language(resolveSyntaxLanguage(languageOrPath))
        .theme(SyntaxThemes.default(darkMode = true))
        .build()
        .getHighlights()
}

fun highlightCodeBlock(text: String, language: String?): AnnotatedString {
    val normalized = text.replace("\r\n", "\n").replace("\r", "\n").replace("\t", "    ")
    val spans = computeCodeHighlights(normalized, language)
    return buildAnnotatedString {
        append(normalized)
        for (h in spans) {
            val start = h.location.start.coerceIn(0, normalized.length)
            val end = h.location.end.coerceIn(start, normalized.length)
            if (start >= end) continue
            val style = when (h) {
                is ColorHighlight -> SpanStyle(color = Color(h.rgb).copy(alpha = 1f))
                is BoldHighlight -> SpanStyle(fontWeight = FontWeight.Bold)
            }
            addStyle(style, start, end)
        }
    }
}

fun highlightCodeLines(text: String, fileName: String): List<AnnotatedString> {
    val normalized = text.replace("\r\n", "\n").replace("\r", "\n").replace("\t", "    ")
    if (normalized.isEmpty()) return listOf(AnnotatedString(""))
    val spans = computeCodeHighlights(normalized, fileName).sortedBy { it.location.start }
    val lines = normalized.split('\n')
    val out = ArrayList<AnnotatedString>(lines.size)
    var lineStart = 0
    var spanCursor = 0
    val spanCount = spans.size
    for (line in lines) {
        val lineEnd = lineStart + line.length
        while (spanCursor < spanCount && spans[spanCursor].location.end <= lineStart) {
            spanCursor++
        }
        out += buildAnnotatedString {
            append(line)
            var idx = spanCursor
            while (idx < spanCount) {
                val h = spans[idx]
                if (h.location.start >= lineEnd) break
                val start = maxOf(h.location.start, lineStart)
                val end = minOf(h.location.end, lineEnd)
                if (start < end) {
                    val style = when (h) {
                        is ColorHighlight -> SpanStyle(color = Color(h.rgb).copy(alpha = 1f))
                        is BoldHighlight -> SpanStyle(fontWeight = FontWeight.Bold)
                    }
                    addStyle(style, start - lineStart, end - lineStart)
                }
                idx++
            }
        }
        lineStart = lineEnd + 1
    }
    return out
}

fun diffChangeLabel(kind: DiffChangeKind): String = when (kind) {
    DiffChangeKind.CREATED -> "Created"
    DiffChangeKind.DELETED -> "Deleted"
    DiffChangeKind.RENAMED -> "Renamed"
    DiffChangeKind.MODIFIED -> "Modified"
}

fun formatUnifiedPatch(doc: FileDiffDocumentDto): String {
    val oldHeader = if (doc.kind == DiffChangeKind.CREATED) "/dev/null" else "a/${doc.path}"
    val newHeader = if (doc.kind == DiffChangeKind.DELETED) "/dev/null" else "b/${doc.path}"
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
    data class Ready(val document: FileDiffDocumentDto) : InlineDiffLoad
    data class Failed(val message: String) : InlineDiffLoad
}

private sealed interface PreviewEntry {
    data class Hunk(val header: String) : PreviewEntry
    data class Line(val line: DiffLineDto, val highlightIndex: Int) : PreviewEntry
}

private data class InlinePreviewData(
    val entries: List<PreviewEntry>,
    val rawCode: String,
    val totalLines: Int,
    val clipped: Boolean,
    val gutterWidth: Dp
)

private fun buildInlinePreview(doc: FileDiffDocumentDto): InlinePreviewData {
    val entries = ArrayList<PreviewEntry>()
    val codeLines = ArrayList<String>()
    var totalLines = 0
    var shownLines = 0
    var clipped = false
    var maxLineNo = 1L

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
    summary: ToolDiffSummaryDto,
    loadDiff: suspend (String) -> FileDiffDocumentDto,
    onOpenFullDiff: (ToolDiffSummaryDto) -> Unit,
    modifier: Modifier = Modifier
) {
    var retryKey by remember(summary.id) { mutableIntStateOf(0) }
    val state by produceState<InlineDiffLoad>(InlineDiffLoad.Loading, summary.id, retryKey) {
        value = InlineDiffLoad.Loading
        value = try {
            InlineDiffLoad.Ready(loadDiff(summary.id))
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Throwable) {
            InlineDiffLoad.Failed(failure.toApiError().message)
        }
    }

    val shape = MaterialTheme.shapes.small
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clip(shape)
            .background(MaterialTheme.colorScheme.background)
            .border(OrchGlass.CardBorder, shape)
            .testTag("inline_diff_card")
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 40.dp)
                .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.86f))
                .padding(start = 12.dp, end = 4.dp)
        ) {
            ChangeKindPill(summary.kind)
            DiffStatCounts(summary.added, summary.removed)
            (state as? InlineDiffLoad.Ready)?.document?.hunks?.size?.takeIf { it > 0 }?.let {
                DiffHunkCountLabel(it)
            }
            Spacer(Modifier.weight(1f))
            val readyDoc = (state as? InlineDiffLoad.Ready)?.document
            if (readyDoc != null) {
                val patch = remember(readyDoc) { formatUnifiedPatch(readyDoc) }
                OrchCopyButton(
                    text = patch,
                    clipLabel = summary.path,
                    contentDescription = "Copy patch",
                    iconSize = 15.dp,
                    buttonSize = 32.dp,
                    resetKey = summary.id,
                    modifier = Modifier.testTag("inline_diff_copy_button")
                )
            }
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .minimumInteractiveComponentSize()
                    .size(32.dp)
                    .clip(CircleShape)
                    .clickable(role = Role.Button) { onOpenFullDiff(summary) }
                    .testTag("inline_diff_expand_button")
            ) {
                Codicon(
                    glyph = Codicons.ScreenFull,
                    contentDescription = "Open full diff",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp
                )
            }
        }
        OrchDivider()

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
                        color = MaterialTheme.colorScheme.primary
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
                ) {
                    preview.entries.forEach { entry ->
                        when (entry) {
                            is PreviewEntry.Hunk -> DiffHunkHeaderRow(entry.header)
                            is PreviewEntry.Line -> DiffCodeRow(
                                line = entry.line,
                                highlighted = highlighted?.getOrNull(entry.highlightIndex),
                                gutterWidth = preview.gutterWidth,
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
                    }
                }
                if (preview.clipped) {
                    OrchDivider()
                    Text(
                        text = "Showing first $MAX_INLINE_PREVIEW_LINES of ${preview.totalLines} lines",
                        style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        textAlign = TextAlign.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(MaterialTheme.colorScheme.surfaceVariant)
                            .padding(horizontal = 12.dp, vertical = 6.dp)
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DiffArtifactView(
    document: FileDiffDocumentDto,
    summary: ToolDiffSummaryDto,
    onOpenFile: (String) -> Unit
) {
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
        var maxLine = 1L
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

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.background)
                .padding(horizontal = OrchDimens.ScreenPadding, vertical = 6.dp)
        ) {
            ChangeKindPill(document.kind)
            DiffStatCounts(document.added, document.removed)
            DiffHunkCountLabel(document.hunks.size)
            Spacer(Modifier.weight(1f))
            if (document.kind != DiffChangeKind.DELETED) {
                OrchActionChip(
                    label = "File",
                    selected = false,
                    onClick = { onOpenFile(summary.path) },
                    modifier = Modifier.testTag("diff_open_file_button")
                )
            }
        }
        OrchDivider()
        if (document.truncated) {
            DiffTruncationBanner()
        }

        SelectionContainer {
            LazyColumn(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.background)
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
                        DiffCodeRow(
                            line = line,
                            highlighted = highlighted?.getOrNull(baseOffset + lineIdx),
                            gutterWidth = gutterWidth,
                            modifier = Modifier.fillMaxWidth()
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
        DiffChangeKind.CREATED -> OrchTheme.colors.success
        DiffChangeKind.DELETED -> MaterialTheme.colorScheme.error
        DiffChangeKind.MODIFIED, DiffChangeKind.RENAMED -> OrchTheme.colors.warning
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
private fun DiffStatCounts(added: Long, removed: Long) {
    val statStyle = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum")
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        if (added > 0L) {
            Text(
                text = "+$added",
                style = statStyle,
                color = OrchTheme.colors.success
            )
        }
        if (removed > 0L) {
            Text(
                text = "-$removed",
                style = statStyle,
                color = MaterialTheme.colorScheme.error
            )
        }
    }
}

@Composable
private fun DiffHunkCountLabel(hunkCount: Int) {
    if (hunkCount <= 0) return
    Text(
        text = if (hunkCount == 1) "1 hunk" else "$hunkCount hunks",
        style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
        color = MaterialTheme.colorScheme.onSurfaceVariant
    )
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
        style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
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
    line: DiffLineDto,
    highlighted: AnnotatedString?,
    gutterWidth: Dp,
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
        DiffLineKind.ADD -> OrchTheme.colors.success
        DiffLineKind.REMOVE -> MaterialTheme.colorScheme.error
        DiffLineKind.CONTEXT -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
    }
    val bodyStyle = MaterialTheme.typography.bodyMedium
    val gutterStyle = bodyStyle.copy(fontFeatureSettings = "tnum")
    val gutterColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f)
    val content = highlighted ?: AnnotatedString(line.text)

    Row(
        modifier = modifier
            .background(bg)
            .padding(vertical = 1.dp, horizontal = 4.dp)
    ) {
        DisableSelection {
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
                style = bodyStyle.copy(
                    fontWeight = if (line.kind == DiffLineKind.CONTEXT) FontWeight.Normal else FontWeight.SemiBold
                ),
                color = signColor,
                textAlign = TextAlign.Center,
                maxLines = 1,
                modifier = Modifier.width(18.dp)
            )
        }
        Text(
            text = if (content.isEmpty()) AnnotatedString(" ") else content,
            style = bodyStyle,
            color = MaterialTheme.colorScheme.onSurface,
            softWrap = true,
            modifier = Modifier
                .weight(1f)
                .padding(end = 8.dp)
        )
    }
}
