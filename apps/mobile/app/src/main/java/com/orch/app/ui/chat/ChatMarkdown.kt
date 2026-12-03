package com.orch.app.ui.chat

import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.sp
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.mikepenz.markdown.model.rememberMarkdownState
import com.mikepenz.markdown.model.rememberStreamingMarkdownState
import com.orch.app.ui.theme.InterFontFamily
import com.orch.app.ui.theme.OrchMonoBody
import com.orch.app.ui.theme.OrchMonoLabel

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
            modifier = modifier.fillMaxWidth()
        )
    } else {
        val state = rememberMarkdownState(text, retainState = true, immediate = true)
        Markdown(
            markdownState = state,
            colors = colors,
            typography = typography,
            modifier = modifier.fillMaxWidth()
        )
    }
}
