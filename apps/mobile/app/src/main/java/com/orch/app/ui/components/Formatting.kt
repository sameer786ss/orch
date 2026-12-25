package com.orch.app.ui.components

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import uniffi.orch_client.formatRelativeTimeMs
import uniffi.orch_client.formatTokens

fun formatTokenCount(tokens: Long, @Suppress("UNUSED_PARAMETER") compactWhole: Boolean = false): String =
    formatTokens(tokens)

fun formatRelativeTime(timestampMillis: Long, nowMillis: Long): String =
    formatRelativeTimeMs(timestampMillis, nowMillis)

fun highlightMatches(text: String, query: String, style: SpanStyle): AnnotatedString {
    if (query.isBlank()) return AnnotatedString(text)
    return buildAnnotatedString {
        var start = 0
        while (start < text.length) {
            val index = text.indexOf(query, startIndex = start, ignoreCase = true)
            if (index < 0) break
            append(text, start, index)
            withStyle(style) { append(text, index, index + query.length) }
            start = index + query.length
        }
        if (start < text.length) append(text, start, text.length)
    }
}
