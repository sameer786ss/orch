package com.orch.app.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.text.font.FontFamily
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
import com.orch.app.ui.theme.OrchDimens
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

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
    compact: Boolean = false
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
        dividerColor = MaterialTheme.colorScheme.outlineVariant,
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
        block = if (compact) 4.dp else 8.dp,
        list = if (compact) 2.dp else 4.dp,
        listItemTop = if (compact) 1.dp else 2.dp,
        listItemBottom = if (compact) 1.dp else 2.dp,
        listIndent = 22.dp,
        blockQuote = PaddingValues(vertical = 2.dp),
        blockQuoteText = PaddingValues(vertical = 2.dp),
        blockQuoteBar = PaddingValues.Absolute(left = 4.dp, top = 2.dp, right = 12.dp, bottom = 2.dp)
    )
    val components = remember {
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
                        style = style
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
                        style = style
                    )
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
    style: TextStyle
) {
    val trimmedCode = remember(code) { code.trimEnd('\n', '\r') }
    val highlighted by produceState(
        initialValue = AnnotatedString(trimmedCode),
        trimmedCode,
        language
    ) {
        value = withContext(Dispatchers.Default) {
            highlightCodeBlock(trimmedCode, language)
        }
    }
    val label = remember(language) {
        language?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() } ?: "code"
    }

    Surface(
        shape = MaterialTheme.shapes.medium,
        color = MaterialTheme.colorScheme.surfaceVariant,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Surface(
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth()
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = OrchDimens.CompactButtonHeight)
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
                        buttonSize = OrchDimens.CompactButtonHeight
                    )
                }
            }
            HorizontalDivider()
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
