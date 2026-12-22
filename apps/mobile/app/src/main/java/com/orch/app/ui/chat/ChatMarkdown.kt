package com.orch.app.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.core.net.toUri
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.toUpperCase
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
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
import com.orch.app.data.OrchSentry
import com.orch.app.ui.components.OrchCopyButton
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.highlightCodeBlock
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import org.intellij.markdown.ast.ASTNode
import org.intellij.markdown.ast.getTextInNode
import org.intellij.markdown.flavours.gfm.GFMElementTypes
import org.intellij.markdown.flavours.gfm.GFMTokenTypes
import java.util.Locale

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
    val baseBodySmall = MaterialTheme.typography.bodySmall
    val baseHeadlineSmall = MaterialTheme.typography.headlineSmall
    val baseTitleLarge = MaterialTheme.typography.titleLarge
    val baseTitleMedium = MaterialTheme.typography.titleMedium
    val baseTitleSmall = MaterialTheme.typography.titleSmall
    val primaryColor = MaterialTheme.colorScheme.primary
    val inlineCodeBg = MaterialTheme.colorScheme.surfaceContainerHigh
    val linkStyles = remember(primaryColor) {
        TextLinkStyles(
            style = SpanStyle(color = primaryColor, textDecoration = TextDecoration.Underline)
        )
    }

    val styles = remember(
        color,
        compact,
        baseBodyLarge,
        baseBodyMedium,
        baseBodySmall,
        baseHeadlineSmall,
        baseTitleLarge,
        baseTitleMedium,
        baseTitleSmall
    ) {
        val body = if (compact) {
            baseBodyMedium.copy(
                color = color,
                fontSize = 13.sp,
                lineHeight = 19.sp,
                letterSpacing = 0.sp
            )
        } else {
            baseBodyLarge.copy(
                color = color,
                lineHeight = 23.sp,
                letterSpacing = 0.sp
            )
        }
        val minHeading = body.fontSize.value
        val codeStyle = (if (compact) baseBodySmall else baseBodyMedium).copy(
            color = color,
            fontFamily = FontFamily.Monospace
        )
        fun heading(
            base: TextStyle,
            sizeSp: Float,
            weight: FontWeight = FontWeight.SemiBold,
            textColor: Color = color
        ): TextStyle {
            val resolved = if (compact) (sizeSp - 2f).coerceAtLeast(minHeading) else sizeSp.coerceAtLeast(minHeading)
            return base.copy(
                fontWeight = weight,
                fontSize = resolved.sp,
                lineHeight = (resolved + 6f).sp,
                color = textColor
            )
        }
        val dimHeadingColor = color.copy(alpha = 0.78f)
        CachedMarkdownStyles(
            h1 = heading(baseHeadlineSmall, 24f, weight = FontWeight.Bold),
            h2 = heading(baseTitleLarge, 20f, weight = FontWeight.Bold),
            h3 = heading(baseTitleMedium, 18f),
            h4 = heading(baseTitleSmall, 16f),
            h5 = heading(baseTitleSmall, 16f, textColor = dimHeadingColor),
            h6 = heading(baseTitleSmall, 16f, textColor = dimHeadingColor),
            body = body,
            mono = codeStyle,
            inlineCode = codeStyle,
            quote = body.copy(color = color.copy(alpha = 0.78f)),
            table = (if (compact) baseBodySmall else baseBodyMedium).copy(color = color)
        )
    }

    val colors = markdownColor(
        text = color,
        codeBackground = MaterialTheme.colorScheme.surfaceVariant,
        inlineCodeBackground = inlineCodeBg,
        dividerColor = OrchGlass.DividerColor,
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
        block = if (compact) 4.dp else 7.dp,
        list = if (compact) 2.dp else 4.dp,
        listItemTop = 1.5.dp,
        listItemBottom = 1.5.dp,
        listIndent = 22.dp,
        blockQuote = PaddingValues(vertical = 2.dp),
        blockQuoteText = PaddingValues(vertical = 2.dp),
        blockQuoteBar = PaddingValues.Absolute(left = 4.dp, top = 2.dp, right = 12.dp, bottom = 2.dp)
    )
    val stickyStreaming = remember { booleanArrayOf(false) }
    if (incremental) stickyStreaming[0] = true
    val useStreaming = incremental || stickyStreaming[0]
    val latestIncremental by rememberUpdatedState(incremental)

    val components = remember(useStreaming) {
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
                        incremental = latestIncremental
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
                        incremental = latestIncremental
                    )
                }
            },
            table = { model ->
                ChatMarkdownTable(
                    content = model.content,
                    node = model.node,
                    style = model.typography.table
                )
            }
        )
    }

    val baseUriHandler = LocalUriHandler.current
    val safeUriHandler = remember(baseUriHandler) {
        object : UriHandler {
            override fun openUri(uri: String) {
                val scheme = runCatching { uri.toUri().scheme?.lowercase(Locale.ROOT) }.getOrNull()
                if (scheme in SAFE_LINK_SCHEMES) {
                    runCatching { baseUriHandler.openUri(uri) }.onFailure { err ->
                        OrchSentry.captureError(err, area = "ui", action = "markdown_open_uri")
                    }
                }
            }
        }
    }

    CompositionLocalProvider(LocalUriHandler provides safeUriHandler) {
        if (useStreaming) {
            var generation by remember { mutableIntStateOf(0) }
            val latestText by rememberUpdatedState(text)
            val streamingState = key(generation) { rememberStreamingMarkdownState() }
            LaunchedEffect(generation) {
                var synced = ""
                val initial = latestText
                if (initial.isNotEmpty()) {
                    streamingState.append(initial)
                    synced = initial
                }
                while (true) {
                    val target = latestText
                    if (target == synced) {
                        snapshotFlow { latestText }.first { it != synced }
                        continue
                    }
                    if (!target.startsWith(synced)) {
                        generation += 1
                        return@LaunchedEffect
                    }
                    if (!latestIncremental) {
                        streamingState.append(target.substring(synced.length))
                        synced = target
                        continue
                    }
                    val nextEnd = nextStreamEndIndex(target, synced.length)
                    streamingState.append(target.substring(synced.length, nextEnd))
                    synced = target.substring(0, nextEnd)
                    if (nextEnd < target.length) {
                        withFrameNanos { }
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
}

private val SAFE_LINK_SCHEMES = setOf("http", "https", "mailto", "tel")

private fun nextStreamEndIndex(text: String, start: Int): Int {
    val remaining = text.length - start
    if (remaining <= 6) return text.length
    val rawStep = (remaining / 5).coerceAtLeast(6)
    var end = (start + rawStep).coerceAtMost(text.length)
    val searchLimit = (end + 6).coerceAtMost(text.length)
    while (end < searchLimit && !text[end - 1].isWhitespace()) {
        end++
    }
    return end
}

private data class HighlightedCodeKey(
    val code: String,
    val language: String?
)

@Composable
private fun ChatCodeBlockCard(
    code: String,
    language: String?,
    style: TextStyle,
    incremental: Boolean
) {
    val trimmedCode = remember(code) { code.trimEnd('\n', '\r') }
    val latestIncremental by rememberUpdatedState(incremental)
    val cacheKey = remember(trimmedCode, language) { HighlightedCodeKey(trimmedCode, language) }
    val highlightedPair by produceState(
        initialValue = HighlightedCodeKey("", null) to AnnotatedString(trimmedCode),
        cacheKey
    ) {
        if (latestIncremental) delay(40)
        val styled = withContext(Dispatchers.Default) {
            highlightCodeBlock(cacheKey.code, cacheKey.language)
        }
        value = cacheKey to styled
    }
    val highlighted = remember(highlightedPair, cacheKey) {
        val (prevKey, prevStyled) = highlightedPair
        when {
            prevKey == cacheKey -> prevStyled
            prevKey.language == cacheKey.language &&
                prevKey.code.isNotEmpty() &&
                cacheKey.code.startsWith(prevKey.code) -> buildAnnotatedString {
                append(prevStyled)
                append(cacheKey.code.substring(prevKey.code.length))
            }
            else -> AnnotatedString(cacheKey.code)
        }
    }
    val label = remember(language) {
        language?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: "code"
    }

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.88f),
        border = OrchGlass.CardBorder,
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.86f),
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = OrchDimens.TouchTarget)
                        .padding(start = 12.dp)
                ) {
                    Text(
                        text = label,
                        style = MaterialTheme.typography.labelMedium.copy(
                            fontFamily = FontFamily.Monospace,
                            fontSize = 12.sp
                        ),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    OrchCopyButton(
                        text = trimmedCode,
                        clipLabel = "code",
                        contentDescription = "Copy code",
                        iconSize = 15.dp,
                        buttonSize = OrchDimens.TouchTarget
                    )
                }
            }
            OrchDivider()
            Text(
                text = highlighted,
                style = style.copy(fontFamily = FontFamily.Monospace),
                softWrap = false,
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 14.dp, vertical = 12.dp)
            )
        }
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
        .removePrefix("|")
        .removeSuffix("|")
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
    style: TextStyle
) {
    val parsed = remember(content, node) { parseTableNode(content, node) }
    if (parsed.columnCount == 0) return

    val annotator = annotatorSettings()
    val headerStyle = remember(style) {
        style.copy(
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 0.04.em
        )
    }
    val dividerColor = OrchGlass.DividerColor
    val cellDividerColor = dividerColor.copy(alpha = dividerColor.alpha * 0.72f)
    val fontScale = LocalDensity.current.fontScale

    val naturalWidths: List<Dp> = remember(content, parsed, fontScale) {
        List(parsed.columnCount) { col ->
            val headerLen = parsed.headerCells.getOrNull(col)
                ?.getTextInNode(content)?.toString()?.trim()?.length ?: 0
            val maxBodyLen = parsed.bodyRows.maxOfOrNull { row ->
                row.getOrNull(col)?.getTextInNode(content)?.toString()?.trim()?.length ?: 0
            } ?: 0
            val chars = maxOf(headerLen, maxBodyLen)
            (chars * 7.8f * fontScale + 28f).dp.coerceIn(88.dp, 240.dp)
        }
    }
    val scrollState = rememberScrollState()

    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val verticalDividersWidth = OrchDimens.DividerThickness * (parsed.columnCount - 1).coerceAtLeast(0)
        val availableWidth = (maxWidth - 2.dp - verticalDividersWidth).coerceAtLeast(0.dp)
        val totalNatural = naturalWidths.fold(0.dp) { acc, w -> acc + w }
        val needsHorizontalScroll = totalNatural > availableWidth && availableWidth > 0.dp
        val columnWidths = if (!needsHorizontalScroll && totalNatural > 0.dp) {
            naturalWidths.map { w -> availableWidth * (w / totalNatural) }
        } else {
            naturalWidths
        }
        val contentWidth = columnWidths.fold(0.dp) { acc, w -> acc + w } + verticalDividersWidth

        Surface(
            shape = MaterialTheme.shapes.medium,
            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.88f),
            border = OrchGlass.CardBorder,
            modifier = Modifier.fillMaxWidth()
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(1.dp)
                    .then(
                        if (needsHorizontalScroll) {
                            Modifier.horizontalScroll(scrollState)
                        } else {
                            Modifier
                        }
                    )
            ) {
                Column(modifier = Modifier.width(contentWidth)) {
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
                            centerVertically = true,
                            uppercase = true
                        )
                        if (parsed.bodyRows.isNotEmpty()) {
                            OrchDivider(
                                color = dividerColor,
                                modifier = Modifier.fillMaxWidth()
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
                            OrchDivider(
                                color = cellDividerColor,
                                modifier = Modifier.fillMaxWidth()
                            )
                        }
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
    centerVertically: Boolean,
    uppercase: Boolean = false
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
                        .width(OrchDimens.DividerThickness)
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
            val annotated = remember(content, cellNode, style, annotator, uppercase) {
                if (cellNode != null) {
                    val trimmed = trimAnnotatedString(
                        content.buildMarkdownAnnotatedString(
                            textNode = cellNode,
                            style = style,
                            annotatorSettings = annotator
                        )
                    )
                    if (uppercase) trimmed.toUpperCase(LocaleList.current) else trimmed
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
