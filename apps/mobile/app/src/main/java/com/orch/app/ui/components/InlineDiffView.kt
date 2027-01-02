package com.orch.app.ui.components

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.orch.app.model.DiffLineKind
import com.orch.app.model.FileDiffLineDto
import com.orch.app.model.FileDiffResponseDto
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun InlineDiffView(
    diff: FileDiffResponseDto,
    fileName: String,
    sourceKey: String,
) {
    if (diff.lines.isEmpty()) {
        OrchEmptyState(title = "No changes to display", glyph = Symbols.Description)
        return
    }

    val palette = OrchTheme.colors.syntax
    val isDark = MaterialTheme.colorScheme.surface.luminance() < 0.5f
    val addedAccent = OrchTheme.colors.success
    val removedAccent = MaterialTheme.colorScheme.error
    val addedBg = addedAccent.copy(alpha = if (isDark) 0.14f else 0.10f)
    val removedBg = removedAccent.copy(alpha = if (isDark) 0.14f else 0.10f)
    val contextLineColor = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f)
    val codeColor = MaterialTheme.colorScheme.onSurface

    val (oldSource, newSource, maxDigits) = remember(diff.lines) {
        buildDiffSources(diff.lines)
    }

    val highlightedOld by produceState<List<AnnotatedString>?>(null, oldSource, fileName, palette) {
        value = if (oldSource.isEmpty()) {
            emptyList()
        } else {
            withContext(Dispatchers.Default) {
                highlightCodeLines(oldSource, fileName, palette)
            }
        }
    }

    val highlightedNew by produceState<List<AnnotatedString>?>(null, newSource, fileName, palette) {
        value = if (newSource.isEmpty()) {
            emptyList()
        } else {
            withContext(Dispatchers.Default) {
                highlightCodeLines(newSource, fileName, palette)
            }
        }
    }

    val listState = key(sourceKey) { rememberLazyListState() }
    val hScroll = key(sourceKey) { rememberScrollState() }
    val gutterWidth = ((maxDigits * 8) + 26).dp

    LazyColumn(
        state = listState,
        contentPadding = PaddingValues(vertical = 8.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        itemsIndexed(
            items = diff.lines,
            key = { index, line -> "$index:${line.kind}:${line.oldLine}:${line.newLine}" },
        ) { _, line ->
            val bgColor = when (line.kind) {
                DiffLineKind.ADDED -> addedBg
                DiffLineKind.REMOVED -> removedBg
                DiffLineKind.CONTEXT -> Color.Transparent
            }
            val accentColor = when (line.kind) {
                DiffLineKind.ADDED -> addedAccent
                DiffLineKind.REMOVED -> removedAccent
                DiffLineKind.CONTEXT -> Color.Transparent
            }
            val lnColor = when (line.kind) {
                DiffLineKind.ADDED -> addedAccent.copy(alpha = 0.9f)
                DiffLineKind.REMOVED -> removedAccent.copy(alpha = 0.9f)
                DiffLineKind.CONTEXT -> contextLineColor
            }
            val sigil = when (line.kind) {
                DiffLineKind.ADDED -> "+"
                DiffLineKind.REMOVED -> "-"
                DiffLineKind.CONTEXT -> " "
            }
            val lineNumber = when (line.kind) {
                DiffLineKind.REMOVED -> line.oldLine
                DiffLineKind.ADDED, DiffLineKind.CONTEXT -> line.newLine ?: line.oldLine
            }
            val highlighted = when (line.kind) {
                DiffLineKind.REMOVED -> line.oldLine?.let { highlightedOld?.getOrNull(it - 1) }
                DiffLineKind.ADDED, DiffLineKind.CONTEXT -> line.newLine?.let { highlightedNew?.getOrNull(it - 1) }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .drawBehind {
                        if (bgColor != Color.Transparent) {
                            drawRect(color = bgColor)
                        }
                        if (accentColor != Color.Transparent) {
                            drawRect(
                                color = accentColor,
                                size = Size(width = 3.dp.toPx(), height = size.height),
                            )
                        }
                    }
                    .padding(vertical = 1.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .width(gutterWidth)
                        .padding(start = OrchDimens.PageGutter / 2, end = 6.dp),
                ) {
                    Text(
                        text = lineNumber?.toString().orEmpty(),
                        style = OrchTextStyles.CodeSmall.copy(fontFeatureSettings = "tnum"),
                        color = lnColor,
                        textAlign = TextAlign.End,
                        maxLines = 1,
                        modifier = Modifier.weight(1f),
                    )
                    Text(
                        text = sigil,
                        style = OrchTextStyles.CodeSmall,
                        color = if (accentColor != Color.Transparent) accentColor else Color.Transparent,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                        modifier = Modifier.width(14.dp),
                    )
                }

                Box(
                    modifier = Modifier
                        .weight(1f)
                        .horizontalScroll(hScroll)
                        .padding(end = OrchDimens.PageGutter),
                ) {
                    if (highlighted != null) {
                        Text(
                            text = if (highlighted.isEmpty()) AnnotatedString(" ") else highlighted,
                            style = OrchTextStyles.CodeSmall,
                            softWrap = false,
                            maxLines = 1,
                        )
                    } else {
                        Text(
                            text = line.content.ifEmpty { " " },
                            style = OrchTextStyles.CodeSmall,
                            color = codeColor,
                            softWrap = false,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
    }
}

private data class DiffSources(
    val oldSource: String,
    val newSource: String,
    val maxDigits: Int,
)

private fun buildDiffSources(lines: List<FileDiffLineDto>): DiffSources {
    var maxOld = 0
    var maxNew = 0
    for (line in lines) {
        line.oldLine?.let { if (it > maxOld) maxOld = it }
        line.newLine?.let { if (it > maxNew) maxNew = it }
    }
    val oldLines = MutableList(maxOld) { "" }
    val newLines = MutableList(maxNew) { "" }
    for (line in lines) {
        line.oldLine?.let { ln ->
            if (ln in 1..oldLines.size) oldLines[ln - 1] = line.content
        }
        line.newLine?.let { ln ->
            if (ln in 1..newLines.size) newLines[ln - 1] = line.content
        }
    }
    val maxLine = maxOf(maxOld, maxNew, 1)
    return DiffSources(
        oldSource = oldLines.joinToString("\n"),
        newSource = newLines.joinToString("\n"),
        maxDigits = maxLine.toString().length.coerceAtLeast(2),
    )
}
