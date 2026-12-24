package com.orch.app.ui.components

import android.text.format.DateUtils
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import java.util.Locale
import kotlin.math.abs
import kotlin.math.round

fun formatTokenCount(tokens: Long, compactWhole: Boolean = false): String = when {
    tokens >= 1_000_000L -> {
        val m = tokens / 1_000_000.0
        val rounded = round(m)
        if (compactWhole && abs(m - rounded) < 0.05) "${rounded.toLong()}M"
        else String.format(Locale.US, "%.1fM", m)
    }
    tokens >= 1_000L -> {
        if (compactWhole) "${tokens / 1_000L}K"
        else String.format(Locale.US, "%.1fK", tokens / 1_000.0)
    }
    else -> tokens.toString()
}

fun formatRelativeTime(timestampMillis: Long, nowMillis: Long): String {
    if ((nowMillis - timestampMillis) < DateUtils.MINUTE_IN_MILLIS) return "Now"
    return DateUtils.getRelativeTimeSpanString(
        timestampMillis,
        nowMillis,
        DateUtils.MINUTE_IN_MILLIS,
        DateUtils.FORMAT_ABBREV_RELATIVE
    ).toString()
}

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
