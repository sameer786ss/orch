package com.orch.app.ui.chat

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mikepenz.markdown.compose.components.markdownComponents
import com.mikepenz.markdown.compose.elements.MarkdownCodeBlock
import com.mikepenz.markdown.compose.elements.MarkdownCodeFence
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.markdownPadding
import com.mikepenz.markdown.model.rememberMarkdownState
import com.orch.app.ui.components.OrchCopyButton
import com.orch.app.ui.components.highlightCodeBlock
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.theme.CodeTextStyle
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.SyntaxPalette
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.Locale

@Immutable
private data class MarkdownStyles(
    val h1: TextStyle,
    val h2: TextStyle,
    val h3: TextStyle,
    val h4: TextStyle,
    val body: TextStyle,
    val code: TextStyle,
    val inlineCode: TextStyle,
    val quote: TextStyle,
    val table: TextStyle
)

@Composable
fun ChatMarkdown(
    text: String,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.onSurface,
    compact: Boolean = false
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val typography = MaterialTheme.typography
    val linkStyles = remember(colors.accentInk) {
        TextLinkStyles(style = SpanStyle(color = colors.accentInk, textDecoration = TextDecoration.Underline))
    }
    val styles = remember(color, compact, colors.inlineCode, typography) {
        val body = if (compact) {
            typography.bodyMedium.copy(color = color, fontSize = 14.sp, lineHeight = 20.sp)
        } else {
            typography.bodyMedium.copy(color = color)
        }
        fun heading(size: Float, weight: FontWeight) = body.copy(
            fontWeight = weight,
            fontSize = (if (compact) size - 2f else size).sp,
            lineHeight = ((if (compact) size - 2f else size) + 6f).sp
        )
        MarkdownStyles(
            h1 = heading(21f, FontWeight.Bold),
            h2 = heading(18f, FontWeight.Bold),
            h3 = heading(16.5f, FontWeight.SemiBold),
            h4 = heading(15.5f, FontWeight.SemiBold),
            body = body,
            code = CodeTextStyle.copy(color = color),
            inlineCode = CodeTextStyle.copy(color = colors.inlineCode, fontSize = if (compact) 13.sp else 13.5.sp),
            quote = body.copy(color = color.copy(alpha = 0.72f)),
            table = typography.bodyMedium.copy(color = color)
        )
    }
    val containerColor = scheme.surfaceContainer
    val dividerColor = scheme.surfaceContainerHigh
    val defaultColors = markdownColor(
        text = color,
        codeBackground = containerColor,
        inlineCodeBackground = Color.Transparent,
        dividerColor = dividerColor,
        tableBackground = containerColor
    )
    val markdownColors = remember(color, containerColor, dividerColor) { defaultColors }

    val defaultTypography = markdownTypography(
        h1 = styles.h1,
        h2 = styles.h2,
        h3 = styles.h3,
        h4 = styles.h4,
        h5 = styles.h4,
        h6 = styles.h4,
        text = styles.body,
        code = styles.code,
        inlineCode = styles.inlineCode,
        quote = styles.quote,
        paragraph = styles.body,
        ordered = styles.body,
        bullet = styles.body,
        list = styles.body,
        textLink = linkStyles,
        table = styles.table
    )
    val markdownTypography = remember(styles, linkStyles) { defaultTypography }

    val defaultPadding = markdownPadding(
        block = if (compact) 4.dp else 6.dp,
        list = if (compact) 2.dp else 3.dp,
        listItemTop = if (compact) 1.dp else 2.dp,
        listItemBottom = if (compact) 1.dp else 2.dp,
        listIndent = 18.dp,
        blockQuote = PaddingValues(vertical = 2.dp),
        blockQuoteText = PaddingValues(vertical = 2.dp),
        blockQuoteBar = PaddingValues.Absolute(left = 4.dp, top = 2.dp, right = 12.dp, bottom = 2.dp)
    )
    val padding = remember(compact) { defaultPadding }

    val syntax = colors.syntax
    val components = remember(syntax) {
        markdownComponents(
            codeFence = { model ->
                MarkdownCodeFence(
                    content = model.content,
                    node = model.node,
                    style = model.typography.code
                ) { code, language, style ->
                    CodeBlock(code = code, language = language, style = style, palette = syntax)
                }
            },
            codeBlock = { model ->
                MarkdownCodeBlock(
                    content = model.content,
                    node = model.node,
                    style = model.typography.code
                ) { code, language, style ->
                    CodeBlock(code = code, language = language, style = style, palette = syntax)
                }
            }
        )
    }

    val baseUriHandler = LocalUriHandler.current
    val safeUriHandler = remember(baseUriHandler) {
        object : UriHandler {
            override fun openUri(uri: String) {
                openExternalUri(baseUriHandler, uri, area = "ui", action = "markdown_open_uri")
            }
        }
    }

    CompositionLocalProvider(LocalUriHandler provides safeUriHandler) {
        val state = rememberMarkdownState(text, retainState = true, immediate = true)
        Markdown(
            markdownState = state,
            colors = markdownColors,
            typography = markdownTypography,
            padding = padding,
            components = components,
            modifier = modifier.fillMaxWidth()
        )
    }
}

@Composable
private fun CodeBlock(
    code: String,
    language: String?,
    style: TextStyle,
    palette: SyntaxPalette
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val trimmed = remember(code) { code.trimEnd('\n', '\r') }
    val highlighted by produceState(initialValue = AnnotatedString(trimmed), trimmed, language, palette) {
        value = withContext(Dispatchers.Default) { highlightCodeBlock(trimmed, language, palette) }
    }
    val label = remember(language) {
        language?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: "code"
    }
    Surface(
        shape = MaterialTheme.shapes.large,
        color = scheme.surfaceContainer,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 16.dp, end = 4.dp, top = 4.dp)
            ) {
                Text(
                    text = label,
                    style = OrchTextStyles.CodeSmall,
                    color = colors.textTertiary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                OrchCopyButton(
                    text = trimmed,
                    clipLabel = "code",
                    contentDescription = "Copy code",
                    iconSize = 16.dp,
                    size = 36.dp
                )
            }
            Text(
                text = highlighted,
                style = style.merge(CodeTextStyle).copy(color = scheme.onSurface),
                softWrap = false,
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(start = 16.dp, end = 16.dp, top = 2.dp, bottom = 14.dp)
            )
        }
    }
}
