package com.orch.app.ui.components

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import com.orch.app.data.extractFileExtension
import com.orch.app.ui.theme.SyntaxPalette
import dev.snipme.highlights.Highlights
import dev.snipme.highlights.model.BoldHighlight
import dev.snipme.highlights.model.CodeHighlight
import dev.snipme.highlights.model.ColorHighlight
import dev.snipme.highlights.model.SyntaxLanguage
import dev.snipme.highlights.model.SyntaxTheme
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import java.util.Locale

private const val MAX_HIGHLIGHT_LINES = 5000
private const val MAX_HIGHLIGHT_CHARS = 250_000

suspend fun highlightCodeBlock(code: String, language: String?, palette: SyntaxPalette): AnnotatedString {
    val normalized = normalizeCode(code)
    if (normalized.isEmpty()) return AnnotatedString("")
    val lineCount = normalized.count { it == '\n' } + 1
    if (normalized.length > MAX_HIGHLIGHT_CHARS || lineCount > MAX_HIGHLIGHT_LINES) {
        return AnnotatedString(normalized)
    }
    val lang = resolveLanguage(language)
    if (lang == SyntaxLanguage.DEFAULT) return AnnotatedString(normalized)
    val spans = computeHighlights(normalized, lang, palette)
    return buildAnnotatedString {
        append(normalized)
        for (span in spans) {
            applySpan(span, 0, normalized.length)
        }
    }
}

suspend fun highlightCodeLines(code: String, fileName: String, palette: SyntaxPalette): List<AnnotatedString> {
    val normalized = normalizeCode(code)
    val rawLines = normalized.split('\n')
    if (normalized.length > MAX_HIGHLIGHT_CHARS || rawLines.size > MAX_HIGHLIGHT_LINES) {
        return rawLines.map { AnnotatedString(it) }.ifEmpty { listOf(AnnotatedString("")) }
    }
    val lang = resolveLanguageFromFileName(fileName)
    if (lang == SyntaxLanguage.DEFAULT) {
        return rawLines.map { AnnotatedString(it) }.ifEmpty { listOf(AnnotatedString("")) }
    }
    val spans = computeHighlights(normalized, lang, palette)
        .sortedBy { it.location.start }
    val context = currentCoroutineContext()
    var cursor = 0
    var spanIdx = 0
    val result = ArrayList<AnnotatedString>(rawLines.size)
    for (line in rawLines) {
        context.ensureActive()
        val lineStart = cursor
        val lineEnd = lineStart + line.length
        while (spanIdx < spans.size && spans[spanIdx].location.end <= lineStart) {
            spanIdx++
        }
        result += buildAnnotatedString {
            append(line)
            var i = spanIdx
            while (i < spans.size) {
                val span = spans[i]
                if (span.location.start >= lineEnd) break
                val localStart = (span.location.start - lineStart).coerceIn(0, line.length)
                val localEnd = (span.location.end - lineStart).coerceIn(0, line.length)
                if (localEnd > localStart) {
                    applyHighlight(span, localStart, localEnd)
                }
                i++
            }
        }
        cursor = lineEnd + 1
    }
    return result.ifEmpty { listOf(AnnotatedString("")) }
}

private suspend fun computeHighlights(
    normalized: String,
    language: SyntaxLanguage,
    palette: SyntaxPalette
): List<CodeHighlight> {
    currentCoroutineContext().ensureActive()
    return Highlights.Builder()
        .code(normalized)
        .language(language)
        .theme(palette.toSyntaxTheme())
        .build()
        .getHighlights()
}

private fun AnnotatedString.Builder.applySpan(span: CodeHighlight, offset: Int, maxLen: Int) {
    val start = (span.location.start - offset).coerceIn(0, maxLen)
    val end = (span.location.end - offset).coerceIn(0, maxLen)
    if (end > start) {
        applyHighlight(span, start, end)
    }
}

private fun AnnotatedString.Builder.applyHighlight(span: CodeHighlight, start: Int, end: Int) {
    when (span) {
        is ColorHighlight -> addStyle(
            SpanStyle(color = Color(0xFF000000L or (span.rgb.toLong() and 0xFFFFFFL))),
            start,
            end
        )
        is BoldHighlight -> addStyle(SpanStyle(fontWeight = FontWeight.Bold), start, end)
    }
}

private fun SyntaxPalette.toSyntaxTheme(): SyntaxTheme = SyntaxTheme(
    key = "orch",
    code = punctuation.toRgb24(),
    keyword = keyword.toRgb24(),
    string = string.toRgb24(),
    literal = constant.toRgb24(),
    comment = comment.toRgb24(),
    metadata = type.toRgb24(),
    multilineComment = comment.toRgb24(),
    punctuation = punctuation.toRgb24(),
    mark = function.toRgb24()
)

private fun Color.toRgb24(): Int = toArgb() and 0xFFFFFF

private fun normalizeCode(code: String): String =
    code.replace("\r\n", "\n").replace('\r', '\n').replace("\t", "    ")

private fun resolveLanguageFromFileName(fileName: String): SyntaxLanguage {
    val base = fileName.substringAfterLast('/').substringAfterLast('\\').lowercase(Locale.ROOT)
    return when {
        base == "dockerfile" || base.startsWith("dockerfile.") -> SyntaxLanguage.SHELL
        base == "makefile" || base == "gnumakefile" || base == "makefile.am" || base == "makefile.in" || base == "cmakelists.txt" -> SyntaxLanguage.SHELL
        base == "gradlew" || base.startsWith(".env") -> SyntaxLanguage.SHELL
        base.startsWith(".") && base.indexOf('.', 1) < 0 -> SyntaxLanguage.DEFAULT
        else -> extractFileExtension(base).ifEmpty { null }?.let(::resolveLanguage) ?: SyntaxLanguage.DEFAULT
    }
}

private fun resolveLanguage(hint: String?): SyntaxLanguage {
    val key = hint?.trim()?.lowercase(Locale.ROOT)?.removePrefix(".") ?: return SyntaxLanguage.DEFAULT
    return when (key) {
        "c", "h" -> SyntaxLanguage.C
        "cc", "cpp", "cxx", "hh", "hpp", "hxx", "c++" -> SyntaxLanguage.CPP
        "cs", "csx", "csharp", "c#" -> SyntaxLanguage.CSHARP
        "coffee", "coffeescript" -> SyntaxLanguage.COFFEESCRIPT
        "dart" -> SyntaxLanguage.DART
        "go" -> SyntaxLanguage.GO
        "java" -> SyntaxLanguage.JAVA
        "js", "mjs", "cjs", "jsx", "javascript" -> SyntaxLanguage.JAVASCRIPT
        "kt", "kts", "kotlin" -> SyntaxLanguage.KOTLIN
        "pl", "pm", "perl" -> SyntaxLanguage.PERL
        "php", "phtml" -> SyntaxLanguage.PHP
        "py", "pyi", "pyw", "python" -> SyntaxLanguage.PYTHON
        "rb", "ruby", "gemspec" -> SyntaxLanguage.RUBY
        "rs", "rust" -> SyntaxLanguage.RUST
        "sh", "bash", "zsh", "shell", "shellscript", "fish", "ash", "dash", "ksh", "csh", "dockerfile", "docker", "makefile", "make", "mk", "env" -> SyntaxLanguage.SHELL
        "swift" -> SyntaxLanguage.SWIFT
        "ts", "mts", "cts", "tsx", "typescript" -> SyntaxLanguage.TYPESCRIPT
        else -> SyntaxLanguage.DEFAULT
    }
}
