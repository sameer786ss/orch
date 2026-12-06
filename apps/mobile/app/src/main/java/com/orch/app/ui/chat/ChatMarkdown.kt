package com.orch.app.ui.chat

import android.content.ClipData
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mikepenz.markdown.annotator.AnnotatorSettings
import com.mikepenz.markdown.annotator.annotatorSettings
import com.mikepenz.markdown.annotator.buildMarkdownAnnotatedString
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownCodeBlock
import com.mikepenz.markdown.compose.elements.MarkdownCodeFence
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.markdownPadding
import com.mikepenz.markdown.model.rememberMarkdownState
import com.mikepenz.markdown.model.rememberStreamingMarkdownState
import com.orch.app.ui.components.highlightCodeBlock
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.InterFontFamily
import com.orch.app.ui.theme.OrchMonoBody
import com.orch.app.ui.theme.OrchMonoLabel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.ast.getTextInNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMTokenTypes

@Immutable
private data class CachedMarkdownStyles(
    val h1: TextStyle,
    val h2: TextStyle,
    val h3: TextStyle,
    val h4: TextStyle,
    val h5: TextStyle,
    val h6: TextStyle,
    val body: TextStyle,
    val mono: TextStyle,
    val inlineCode: TextStyle,
    val quote: TextStyle,
    val table: TextStyle
)

@Composable
fun ChatMarkdown(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurface,
    compact: Boolean = false,
    incremental: Boolean = false
) {
    val baseBodyLarge = MaterialTheme.typography.bodyLarge
    val baseBodyMedium = MaterialTheme.typography.bodyMedium
    val primaryColor = MaterialTheme.colorScheme.primary
    val linkStyles = remember(primaryColor) {
        TextLinkStyles(
            style = SpanStyle(color = primaryColor, textDecoration = TextDecoration.Underline)
        )
    }

    val styles = remember(color, compact, baseBodyLarge, baseBodyMedium) {
        val body = if (compact) {
            baseBodyMedium.copy(color = color)
        } else {
            baseBodyLarge.copy(color = color)
        }
        val heading = { size: Int ->
            val scaled = if (compact) (size - 4).coerceAtLeast(13) else size
            TextStyle(
                fontFamily = InterFontFamily,
                fontWeight = FontWeight.SemiBold,
                fontSize = scaled.sp,
                lineHeight = (scaled + 6).sp,
                color = color
            )
        }
        val mono = (if (compact) OrchMonoLabel else OrchMonoBody).copy(color = color)
        val inlineCode = (if (compact) OrchMonoLabel else OrchMonoBody).copy(
            fontSize = if (compact) 12.5.sp else 14.sp,
            color = color
        )
        CachedMarkdownStyles(
            h1 = heading(22),
            h2 = heading(18),
            h3 = heading(16),
            h4 = heading(15),
            h5 = heading(14),
            h6 = heading(14),
            body = body,
            mono = mono,
            inlineCode = inlineCode,
            quote = body.copy(color = color.copy(alpha = 0.78f)),
            table = baseBodyMedium.copy(color = color)
        )
    }

    val colors = markdownColor(
        text = color,
        codeBackground = MaterialTheme.colorScheme.surfaceVariant,
        inlineCodeBackground = MaterialTheme.colorScheme.surfaceContainerHigh,
        dividerColor = MaterialTheme.colorScheme.outline,
        tableBackground = MaterialTheme.colorScheme.surfaceVariant
    )
    val typography = markdownTypography(
        h1 = styles.h1,
        h2 = styles.h2,
        h3 = styles.h3,
        h4 = styles.h4,
        h5 = styles.h5,
        h6 = styles.h6,
        text = styles.body,
        code = styles.mono,
        inlineCode = styles.inlineCode,
        quote = styles.quote,
        paragraph = styles.body,
        ordered = styles.body,
        bullet = styles.body,
        list = styles.body,
        textLink = linkStyles,
        table = styles.table
    )
    val padding = markdownPadding(
        block = if (compact) 6.dp else 10.dp,
        list = if (compact) 4.dp else 6.dp,
        listItemTop = if (compact) 2.dp else 3.dp,
        listItemBottom = if (compact) 2.dp else 3.dp,
        listIndent = 14.dp,
        blockQuote = PaddingValues(vertical = if (compact) 4.dp else 6.dp),
        blockQuoteText = PaddingValues(vertical = 2.dp),
        blockQuoteBar = PaddingValues.Absolute(left = 4.dp, top = 2.dp, right = 10.dp, bottom = 2.dp)
    )
    val components = remember(compact) {
        val blockVerticalGap = if (compact) 4.dp else 6.dp
        markdownComponents(
            codeFence = { model ->
                MarkdownCodeFence(
                    content = model.content,
                    node = model.node,
                    style = model.typography.code
                ) { code, language, style ->
                    ChatCodeBlockCard(
                        code = code,
                        language = language,
                        style = style,
                        verticalPadding = blockVerticalGap
                    )
                }
            },
            codeBlock = { model ->
                MarkdownCodeBlock(
                    content = model.content,
                    node = model.node,
                    style = model.typography.code
                ) { code, language, style ->
                    ChatCodeBlockCard(
                        code = code,
                        language = language,
                        style = style,
                        verticalPadding = blockVerticalGap
                    )
                }
            },
            table = { model ->
                ChatMarkdownTable(
                    content = model.content,
                    node = model.node,
                    style = model.typography.table,
                    verticalPadding = blockVerticalGap
                )
            }
        )
    }

    val useStreaming = remember { incremental }
    if (useStreaming) {
        var generation by remember { mutableIntStateOf(0) }
        val latestText by rememberUpdatedState(text)
        val streamingState = key(generation) { rememberStreamingMarkdownState() }
        LaunchedEffect(generation, streamingState) {
            var synced = ""
            snapshotFlow { latestText }.collect { target ->
                if (!target.startsWith(synced)) {
                    generation += 1
                    return@collect
                }
                if (target.length > synced.length) {
                    streamingState.append(target.substring(synced.length))
                    synced = target
                }
            }
        }
        Markdown(
            streamingMarkdownState = streamingState,
            colors = colors,
            typography = typography,
            padding = padding,
            components = components,
            modifier = modifier.fillMaxWidth()
        )
    } else {
        val state = rememberMarkdownState(text, retainState = true, immediate = true)
        Markdown(
            markdownState = state,
            colors = colors,
            typography = typography,
            padding = padding,
            components = components,
            modifier = modifier.fillMaxWidth()
        )
    }
}

@Composable
private fun ChatCodeBlockCard(
    code: String,
    language: String?,
    style: TextStyle,
    verticalPadding: Dp = 6.dp
) {
    val trimmedCode = remember(code) { code.trimEnd('\n', '\r') }
    val highlighted = remember(trimmedCode, language) {
        highlightCodeBlock(trimmedCode, language)
    }
    val label = remember(language) {
        language?.trim()?.lowercase()?.takeIf { it.isNotEmpty() } ?: "code"
    }
    val clipboard = LocalClipboard.current
    val scope = rememberCoroutineScope()
    var copied by remember { mutableStateOf(false) }

    LaunchedEffect(copied) {
        if (copied) {
            delay(1500)
            copied = false
        }
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = verticalPadding)
            .clip(MaterialTheme.shapes.medium)
            .border(1.dp, MaterialTheme.colorScheme.outline, MaterialTheme.shapes.medium)
            .background(MaterialTheme.colorScheme.surfaceVariant)
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 34.dp)
                .background(MaterialTheme.colorScheme.surfaceContainerHigh)
                .padding(start = 12.dp, end = 4.dp)
        ) {
            Text(
                text = label,
                style = OrchMonoLabel,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(32.dp)
                    .clip(MaterialTheme.shapes.extraSmall)
                    .clickable {
                        scope.launch {
                            clipboard.setClipEntry(ClipEntry(ClipData.newPlainText("code", trimmedCode)))
                            copied = true
                        }
                    }
            ) {
                Codicon(
                    resId = if (copied) Codicons.Check else Codicons.Copy,
                    contentDescription = if (copied) "Copied" else "Copy code",
                    tint = if (copied) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
                    size = 15.dp
                )
            }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outline)
        Text(
            text = highlighted,
            style = style,
            softWrap = true,
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 10.dp)
        )
    }
}

private data class ParsedTable(
    val headerCells: List<ASTNode>,
    val bodyRows: List<List<ASTNode>>,
    val alignments: List<TextAlign>,
    val columnCount: Int
)

private fun parseTableNode(content: String, tableNode: ASTNode): ParsedTable {
    var headerCells: List<ASTNode> = emptyList()
    val bodyRows = ArrayList<List<ASTNode>>()
    var alignments: List<TextAlign> = emptyList()

    for (child in tableNode.children) {
        when (child.type) {
            GFMElementTypes.HEADER -> {
                headerCells = child.children.filter { it.type == GFMTokenTypes.CELL }
            }
            GFMElementTypes.ROW -> {
                val cells = child.children.filter { it.type == GFMTokenTypes.CELL }
                if (cells.isNotEmpty()) bodyRows += cells
            }
            GFMTokenTypes.TABLE_SEPARATOR -> {
                alignments = parseSeparatorAlignments(child.getTextInNode(content).toString())
            }
        }
    }
    val colCount = maxOf(headerCells.size, bodyRows.maxOfOrNull { it.size } ?: 0)
    return ParsedTable(
        headerCells = headerCells,
        bodyRows = bodyRows,
        alignments = alignments,
        columnCount = colCount
    )
}

private fun parseSeparatorAlignments(raw: String): List<TextAlign> =
    raw.trim()
        .trim('|')
        .split('|')
        .map { segment ->
            val s = segment.trim()
            val left = s.startsWith(':')
            val right = s.endsWith(':')
            when {
                left && right -> TextAlign.Center
                right -> TextAlign.End
                else -> TextAlign.Start
            }
        }

private fun trimAnnotatedString(source: AnnotatedString): AnnotatedString {
    val text = source.text
    var start = 0
    var end = text.length
    while (start < end && text[start].isWhitespace()) start++
    while (end > start && text[end - 1].isWhitespace()) end--
    return if (start == 0 && end == text.length) source else source.subSequence(start, end)
}

@Composable
private fun ChatMarkdownTable(
    content: String,
    node: ASTNode,
    style: TextStyle,
    verticalPadding: Dp = 6.dp
) {
    val parsed = remember(content, node) { parseTableNode(content, node) }
    if (parsed.columnCount == 0) return

    val annotator = annotatorSettings()
    val headerStyle = remember(style) {
        style.copy(fontWeight = FontWeight.SemiBold)
    }
    val dividerColor = MaterialTheme.colorScheme.outline
    val cellDividerColor = dividerColor.copy(alpha = 0.65f)

    val naturalWidths: List<Dp> = remember(content, parsed) {
        List(parsed.columnCount) { col ->
            val headerLen = parsed.headerCells.getOrNull(col)
                ?.getTextInNode(content)?.toString()?.trim()?.length ?: 0
            val maxBodyLen = parsed.bodyRows.maxOfOrNull { row ->
                row.getOrNull(col)?.getTextInNode(content)?.toString()?.trim()?.length ?: 0
            } ?: 0
            val chars = maxOf(headerLen, maxBodyLen)
            (chars * 7.8f + 28f).dp.coerceIn(76.dp, 220.dp)
        }
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = verticalPadding)
    ) {
        val verticalDividersWidth = 1.dp * (parsed.columnCount - 1).coerceAtLeast(0)
        val availableWidth = (maxWidth - 2.dp - verticalDividersWidth).coerceAtLeast(0.dp)
        val totalNatural = naturalWidths.fold(0.dp) { acc, w -> acc + w }
        val needsScroll = totalNatural > availableWidth
        val columnWidths = if (!needsScroll && totalNatural > 0.dp) {
            naturalWidths.map { w -> availableWidth * (w / totalNatural) }
        } else {
            naturalWidths
        }
        val tableContentWidth = columnWidths.fold(0.dp) { acc, w -> acc + w } + verticalDividersWidth

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(MaterialTheme.shapes.medium)
                .border(1.dp, dividerColor, MaterialTheme.shapes.medium)
                .background(MaterialTheme.colorScheme.surfaceVariant)
        ) {
            Column(
                modifier = if (needsScroll) {
                    Modifier.horizontalScroll(rememberScrollState())
                } else {
                    Modifier.fillMaxWidth()
                }
            ) {
                if (parsed.headerCells.isNotEmpty()) {
                    TableRowView(
                        content = content,
                        cells = parsed.headerCells,
                        alignments = parsed.alignments,
                        columnWidths = columnWidths,
                        style = headerStyle,
                        annotator = annotator,
                        dividerColor = dividerColor,
                        backgroundColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                        centerVertically = true
                    )
                    if (parsed.bodyRows.isNotEmpty()) {
                        HorizontalDivider(
                            color = dividerColor,
                            modifier = Modifier.width(tableContentWidth)
                        )
                    }
                }
                parsed.bodyRows.forEachIndexed { rowIndex, rowCells ->
                    TableRowView(
                        content = content,
                        cells = rowCells,
                        alignments = parsed.alignments,
                        columnWidths = columnWidths,
                        style = style,
                        annotator = annotator,
                        dividerColor = cellDividerColor,
                        backgroundColor = Color.Transparent,
                        centerVertically = false
                    )
                    if (rowIndex < parsed.bodyRows.lastIndex) {
                        HorizontalDivider(
                            color = cellDividerColor,
                            modifier = Modifier.width(tableContentWidth)
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TableRowView(
    content: String,
    cells: List<ASTNode>,
    alignments: List<TextAlign>,
    columnWidths: List<Dp>,
    style: TextStyle,
    annotator: AnnotatorSettings,
    dividerColor: Color,
    backgroundColor: Color,
    centerVertically: Boolean
) {
    Row(
        modifier = Modifier
            .height(IntrinsicSize.Min)
            .background(backgroundColor)
    ) {
        columnWidths.forEachIndexed { col, width ->
            if (col > 0) {
                Box(
                    modifier = Modifier
                        .fillMaxHeight()
                        .width(1.dp)
                        .background(dividerColor)
                )
            }
            val cellNode = cells.getOrNull(col)
            val align = alignments.getOrElse(col) { TextAlign.Start }
            val cellAlignment = when {
                centerVertically && align == TextAlign.Center -> Alignment.Center
                centerVertically && align == TextAlign.End -> Alignment.CenterEnd
                centerVertically -> Alignment.CenterStart
                align == TextAlign.Center -> Alignment.TopCenter
                align == TextAlign.End -> Alignment.TopEnd
                else -> Alignment.TopStart
            }
            val annotated = remember(content, cellNode, style, annotator) {
                if (cellNode != null) {
                    trimAnnotatedString(
                        content.buildMarkdownAnnotatedString(
                            textNode = cellNode,
                            style = style,
                            annotatorSettings = annotator
                        )
                    )
                } else {
                    AnnotatedString("")
                }
            }
            Box(
                contentAlignment = cellAlignment,
                modifier = Modifier
                    .width(width)
                    .fillMaxHeight()
                    .padding(horizontal = 12.dp, vertical = 8.dp)
            ) {
                Text(
                    text = annotated,
                    style = style.copy(textAlign = align),
                    softWrap = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }
    }
}
