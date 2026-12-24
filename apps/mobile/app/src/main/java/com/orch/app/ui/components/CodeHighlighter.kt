package com.orch.app.ui.components

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import com.orch.app.data.extractFileExtension
import com.orch.app.ui.theme.SyntaxPalette
import java.util.Locale

private enum class SyntaxLanguage {
    C_LIKE,
    RUST,
    HCL,
    PYTHON,
    SHELL,
    JSON,
    JSONC,
    YAML,
    TOML,
    INI,
    MARKUP,
    CSS,
    SCSS,
    SQL,
    DIFF,
    MARKDOWN,
    PLAIN
}

private val COMMON_KEYWORDS = setOf(
    "abstract", "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
    "data", "debugger", "default", "defer", "def", "del", "delete", "do", "dyn", "elif", "else",
    "enum", "except", "export", "extends", "extern", "fallthrough", "final", "finally", "fn",
    "for", "from", "fun", "func", "function", "global", "go", "goto", "if", "impl", "implements",
    "import", "in", "init", "inline", "instanceof", "interface", "internal", "is", "lambda",
    "let", "loop", "match", "mod", "module", "mut", "namespace", "native", "new", "noinline",
    "nonlocal", "not", "object", "open", "operator", "or", "out", "override", "package", "pass",
    "private", "protected", "pub", "public", "raise", "range", "readonly", "ref", "reified",
    "return", "sealed", "select", "static", "struct", "super", "suspend", "switch", "synchronized",
    "tailrec", "template", "this", "throw", "throws", "trait", "try", "type", "typealias",
    "typedef", "typeof", "unsafe", "use", "using", "val", "var", "vararg", "virtual", "void",
    "volatile", "when", "where", "while", "with", "yield", "and"
)

private val SHELL_KEYWORDS = setOf(
    "if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac",
    "in", "function", "select", "time", "export", "local", "readonly", "unset", "shift",
    "return", "exit", "break", "continue", "set", "trap", "source", "eval", "exec"
)

private val SQL_KEYWORDS = setOf(
    "select", "from", "where", "insert", "into", "values", "update", "set", "delete", "create",
    "table", "index", "view", "alter", "drop", "join", "inner", "left", "right", "outer", "full",
    "cross", "on", "group", "by", "order", "having", "limit", "offset", "as", "and", "or", "not",
    "in", "is", "null", "distinct", "union", "all", "exists", "between", "like", "ilike", "case",
    "when", "then", "else", "end", "primary", "key", "foreign", "references", "unique", "default",
    "constraint", "returning", "with", "recursive", "asc", "desc", "begin", "commit", "rollback",
    "transaction", "cascade", "conflict", "do", "nothing"
)

private val CONSTANTS = setOf(
    "true", "false", "null", "nil", "none", "None", "True", "False", "undefined", "NaN", "Infinity"
)

private val BUILTIN_TYPES = setOf(
    "any", "bool", "boolean", "byte", "char", "double", "f32", "f64", "float", "i8", "i16", "i32",
    "i64", "i128", "int", "isize", "long", "never", "number", "short", "str", "string",
    "symbol", "u8", "u16", "u32", "u64", "u128", "uint", "unknown", "usize", "Int", "Long",
    "Double", "Float", "Boolean", "String", "Unit", "Nothing", "Any", "Byte", "Short", "Char",
    "List", "Map", "Set", "Sequence", "Array", "Pair", "Triple", "Result", "Flow", "StateFlow",
    "MutableStateFlow", "Modifier", "Color", "Dp", "TextStyle", "AnnotatedString", "Promise",
    "Record", "Partial", "Required", "Readonly", "Pick", "Omit"
)

private const val MAX_HIGHLIGHT_LINES = 5000
private const val MAX_HIGHLIGHT_CHARS = 250_000

suspend fun highlightCodeBlock(code: String, language: String?, palette: SyntaxPalette): AnnotatedString =
    SyntaxHighlighter(palette).block(code, language)

suspend fun highlightCodeLines(code: String, fileName: String, palette: SyntaxPalette): List<AnnotatedString> =
    SyntaxHighlighter(palette).lines(code, fileName)

private class SyntaxHighlighter(palette: SyntaxPalette) {
    private val commentStyle = SpanStyle(color = palette.comment)
    private val keywordStyle = SpanStyle(color = palette.keyword)
    private val stringStyle = SpanStyle(color = palette.string)
    private val functionStyle = SpanStyle(color = palette.function)
    private val constantStyle = SpanStyle(color = palette.constant)
    private val typeStyle = SpanStyle(color = palette.type)
    private val tagStyle = SpanStyle(color = palette.tag)
    private val punctuationStyle = SpanStyle(color = palette.punctuation)

    suspend fun block(code: String, language: String?): AnnotatedString {
        val normalized = normalizeCode(code)
        if (normalized.isEmpty()) return AnnotatedString("")
        val rawLines = normalized.split('\n')
        if (normalized.length > MAX_HIGHLIGHT_CHARS || rawLines.size > MAX_HIGHLIGHT_LINES) {
            return AnnotatedString(normalized)
        }
        val lang = resolveLanguage(language)
        val lines = highlightNormalizedLines(rawLines, lang)
        return buildAnnotatedString {
            lines.forEachIndexed { index, line ->
                if (index > 0) append('\n')
                append(line)
            }
        }
    }

    suspend fun lines(code: String, fileName: String): List<AnnotatedString> {
        val normalized = normalizeCode(code)
        val rawLines = normalized.split('\n')
        if (normalized.length > MAX_HIGHLIGHT_CHARS || rawLines.size > MAX_HIGHLIGHT_LINES) {
            return rawLines.map { AnnotatedString(it) }.ifEmpty { listOf(AnnotatedString("")) }
        }
        val lang = resolveLanguageFromFileName(fileName)
        return highlightNormalizedLines(rawLines, lang).ifEmpty { listOf(AnnotatedString("")) }
    }

    private fun normalizeCode(code: String): String =
        code.replace("\r\n", "\n").replace('\r', '\n').replace("\t", "    ")

    private fun resolveLanguageFromFileName(fileName: String): SyntaxLanguage {
        val base = fileName.substringAfterLast('/').substringAfterLast('\\').lowercase(Locale.ROOT)
        return when {
            base == "dockerfile" || base.startsWith("dockerfile.") -> SyntaxLanguage.SHELL
            base == "makefile" || base == "gnumakefile" || base == "makefile.am" || base == "makefile.in" || base == "cmakelists.txt" -> SyntaxLanguage.SHELL
            base == "gradlew" -> SyntaxLanguage.SHELL
            base.startsWith(".env") -> SyntaxLanguage.SHELL
            base.startsWith(".") && base.indexOf('.', 1) < 0 -> SyntaxLanguage.PLAIN
            else -> extractFileExtension(base).ifEmpty { null }?.let(::resolveLanguage) ?: SyntaxLanguage.PLAIN
        }
    }

    private fun resolveLanguage(hint: String?): SyntaxLanguage {
        val key = hint?.trim()?.lowercase(Locale.ROOT)?.removePrefix(".") ?: return SyntaxLanguage.PLAIN
        return when (key) {
            "", "txt", "text", "plain", "log" -> SyntaxLanguage.PLAIN
            "rs", "rust" -> SyntaxLanguage.RUST
            "hcl", "tf", "tfvars", "terraform" -> SyntaxLanguage.HCL
            "kt", "kts", "kotlin", "java", "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
            "c", "h", "cc", "cpp", "cxx", "hh", "hpp", "hxx", "cs", "csx", "csharp", "go", "swift",
            "dart", "scala", "sc", "groovy", "gradle", "php", "phtml", "zig", "proto", "graphql", "gql",
            "sol", "prisma" -> SyntaxLanguage.C_LIKE
            "py", "pyi", "pyw", "python", "rb", "ruby", "r", "pl", "perl", "ex", "exs", "elixir" -> SyntaxLanguage.PYTHON
            "sh", "bash", "zsh", "shell", "shellscript", "fish", "ash", "dash", "ksh", "csh",
            "ps1", "psm1", "psd1", "powershell", "dockerfile", "docker", "makefile", "make", "mk", "env" -> SyntaxLanguage.SHELL
            "json", "jsonl", "ndjson", "arb" -> SyntaxLanguage.JSON
            "jsonc", "json5" -> SyntaxLanguage.JSONC
            "yaml", "yml" -> SyntaxLanguage.YAML
            "toml" -> SyntaxLanguage.TOML
            "ini", "cfg", "conf", "cnf", "properties" -> SyntaxLanguage.INI
            "xml", "xsl", "xslt", "xsd", "html", "htm", "svg", "xhtml", "plist", "xaml",
            "csproj", "fsproj", "vbproj", "svelte", "vue", "astro" -> SyntaxLanguage.MARKUP
            "css", "pcss" -> SyntaxLanguage.CSS
            "scss", "sass", "less" -> SyntaxLanguage.SCSS
            "sql", "psql", "ddl", "dml" -> SyntaxLanguage.SQL
            "diff", "patch" -> SyntaxLanguage.DIFF
            "md", "markdown", "mdown", "mkdn", "mdx" -> SyntaxLanguage.MARKDOWN
            else -> SyntaxLanguage.PLAIN
        }
    }

    private data class BlockState(
        var inBlockComment: Boolean = false,
        var inXmlComment: Boolean = false,
        var inCdata: Boolean = false,
        var inXmlTag: Boolean = false,
        var inFence: Boolean = false,
        var fenceChar: Char = '\u0000',
        var fenceLength: Int = 0,
        var stringQuote: String? = null
    )

    private suspend fun highlightNormalizedLines(
        lines: List<String>,
        lang: SyntaxLanguage
    ): List<AnnotatedString> {
        if (lang == SyntaxLanguage.PLAIN) {
            return lines.map { AnnotatedString(it) }
        }
        val state = BlockState()
        val context = currentCoroutineContext()
        return lines.map { line ->
            context.ensureActive()
            when (lang) {
                SyntaxLanguage.DIFF -> highlightDiffLine(line)
                SyntaxLanguage.MARKDOWN -> highlightMarkdownLine(line, state)
                SyntaxLanguage.JSON -> highlightJsonLine(line, state, allowComments = false)
                SyntaxLanguage.JSONC -> highlightJsonLine(line, state, allowComments = true)
                SyntaxLanguage.YAML -> highlightYamlLine(line)
                SyntaxLanguage.TOML -> highlightTomlLine(line)
                SyntaxLanguage.INI -> highlightIniLine(line)
                SyntaxLanguage.MARKUP -> highlightMarkupLine(line, state)
                SyntaxLanguage.CSS -> highlightCssLine(line, state, allowLineComments = false)
                SyntaxLanguage.SCSS -> highlightCssLine(line, state, allowLineComments = true)
                SyntaxLanguage.SQL -> highlightSqlLine(line, state)
                SyntaxLanguage.SHELL -> highlightShellLine(line)
                SyntaxLanguage.PYTHON -> highlightCodeLine(line, state, hashComments = true, slashComments = false, isRust = false)
                SyntaxLanguage.HCL -> highlightCodeLine(line, state, hashComments = true, slashComments = true, isRust = false)
                SyntaxLanguage.RUST -> highlightCodeLine(line, state, hashComments = false, slashComments = true, isRust = true)
                SyntaxLanguage.C_LIKE -> highlightCodeLine(line, state, hashComments = false, slashComments = true, isRust = false)
                SyntaxLanguage.PLAIN -> AnnotatedString(line)
            }
        }
    }

    private fun highlightDiffLine(line: String): AnnotatedString = buildAnnotatedString {
        append(line)
        val style = when {
            line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff ") || line.startsWith("index ") -> typeStyle
            line == "+++" || line == "---" -> typeStyle
            line.startsWith("@@") -> functionStyle
            line.startsWith("+") -> tagStyle
            line.startsWith("-") -> keywordStyle
            else -> null
        }
        if (style != null) addStyle(style, 0, line.length)
    }

    private fun highlightMarkdownLine(line: String, state: BlockState): AnnotatedString = buildAnnotatedString {
        append(line)
        val trimmed = line.trimStart()
        val fenceMarker = matchFenceMarker(trimmed)
        if (state.inFence) {
            if (fenceMarker != null && fenceMarker.first == state.fenceChar && fenceMarker.second >= state.fenceLength &&
                trimmed.substring(fenceMarker.second).isBlank()
            ) {
                state.inFence = false
                state.fenceChar = '\u0000'
                state.fenceLength = 0
            }
            addStyle(commentStyle, 0, line.length)
            return@buildAnnotatedString
        }
        if (fenceMarker != null) {
            state.inFence = true
            state.fenceChar = fenceMarker.first
            state.fenceLength = fenceMarker.second
            addStyle(commentStyle, 0, line.length)
            return@buildAnnotatedString
        }
        when {
            isAtxHeading(trimmed) -> addStyle(tagStyle, 0, line.length)
            trimmed.startsWith(">") -> addStyle(commentStyle, 0, line.length)
            trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("+ ") -> {
                val idx = line.indexOfFirst { !it.isWhitespace() }
                if (idx >= 0) addStyle(keywordStyle, idx, idx + 1)
            }
        }
        var i = 0
        while (i < line.length) {
            if (line[i] == '`') {
                var tickEnd = i
                while (tickEnd < line.length && line[tickEnd] == '`') tickEnd++
                val ticks = tickEnd - i
                var search = tickEnd
                var closeStart = -1
                while (search < line.length) {
                    if (line[search] == '`') {
                        var runEnd = search
                        while (runEnd < line.length && line[runEnd] == '`') runEnd++
                        if (runEnd - search == ticks) {
                            closeStart = search
                            break
                        }
                        search = runEnd
                    } else {
                        search++
                    }
                }
                if (closeStart >= 0) {
                    addStyle(stringStyle, i, closeStart + ticks)
                    i = closeStart + ticks
                    continue
                }
                i = tickEnd
                continue
            }
            i++
        }
    }

    private fun matchFenceMarker(trimmed: String): Pair<Char, Int>? {
        if (trimmed.length < 3) return null
        val ch = trimmed[0]
        if (ch != '`' && ch != '~') return null
        var count = 0
        while (count < trimmed.length && trimmed[count] == ch) count++
        if (count < 3) return null
        if (ch == '`' && trimmed.substring(count).contains('`')) return null
        return ch to count
    }

    private fun isAtxHeading(trimmed: String): Boolean {
        var count = 0
        while (count < trimmed.length && trimmed[count] == '#') count++
        if (count !in 1..6) return false
        return count == trimmed.length || trimmed[count].isWhitespace()
    }

    private fun highlightJsonLine(
        line: String,
        state: BlockState,
        allowComments: Boolean
    ): AnnotatedString = buildAnnotatedString {
        append(line)
        val n = line.length
        var i = 0
        while (i < n) {
            if (allowComments && state.inBlockComment) {
                val end = line.indexOf("*/", i)
                if (end < 0) {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                addStyle(commentStyle, i, end + 2)
                state.inBlockComment = false
                i = end + 2
                continue
            }
            val c = line[i]
            when {
                allowComments && c == '/' && i + 1 < n && line[i + 1] == '/' -> {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                allowComments && c == '/' && i + 1 < n && line[i + 1] == '*' -> {
                    val end = line.indexOf("*/", i + 2)
                    if (end < 0) {
                        addStyle(commentStyle, i, n)
                        state.inBlockComment = true
                        return@buildAnnotatedString
                    }
                    addStyle(commentStyle, i, end + 2)
                    i = end + 2
                }
                c == '"' -> {
                    val end = scanQuoted(line, i, '"', allowEscapes = true)
                    var look = end
                    while (look < n && line[look].isWhitespace()) look++
                    val isKey = look < n && line[look] == ':'
                    addStyle(if (isKey) constantStyle else stringStyle, i, end)
                    i = end
                }
                (c == '-' && i + 1 < n && line[i + 1].isDigit()) || c.isDigit() -> {
                    val end = scanNumber(line, i)
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c.isLetter() -> {
                    val end = scanIdentifier(line, i)
                    val word = line.substring(i, end)
                    if (word == "true" || word == "false" || word == "null") {
                        addStyle(keywordStyle, i, end)
                    }
                    i = end
                }
                c in "{}[],:" -> {
                    addStyle(punctuationStyle, i, i + 1)
                    i++
                }
                else -> i++
            }
        }
    }

    private fun highlightYamlLine(line: String): AnnotatedString = buildAnnotatedString {
        append(line)
        val n = line.length
        val trimmed = line.trimStart()
        if (trimmed.startsWith("#")) {
            addStyle(commentStyle, 0, n)
            return@buildAnnotatedString
        }
        if (trimmed == "---" || trimmed == "...") {
            addStyle(punctuationStyle, 0, n)
            return@buildAnnotatedString
        }
        val colonIdx = findUnquotedChar(line, ':', hashComments = true, singleQuoteEscapes = false)
        val keyEnd = if (colonIdx > 0 && (colonIdx + 1 == n || line[colonIdx + 1].isWhitespace())) colonIdx else -1
        if (keyEnd > 0) {
            var start = line.indexOfFirst { !it.isWhitespace() }.coerceAtLeast(0)
            if (start < keyEnd && line[start] == '-' && start + 1 < n && line[start + 1].isWhitespace()) {
                addStyle(punctuationStyle, start, start + 1)
                start++
                while (start < keyEnd && line[start].isWhitespace()) start++
            }
            if (start < keyEnd) {
                addStyle(constantStyle, start, keyEnd)
            }
            addStyle(punctuationStyle, keyEnd, keyEnd + 1)
        }
        val valueStart = if (keyEnd >= 0) keyEnd + 1 else 0
        highlightSimpleValues(this, line, valueStart, hashComments = true, singleQuoteEscapes = false)
    }

    private fun highlightTomlLine(line: String): AnnotatedString = buildAnnotatedString {
        append(line)
        val trimmed = line.trimStart()
        val lead = line.length - trimmed.length
        if (trimmed.startsWith("#")) {
            addStyle(commentStyle, 0, line.length)
            return@buildAnnotatedString
        }
        if (trimmed.startsWith("[")) {
            val commentIdx = findUnquotedChar(line, '#', hashComments = true, singleQuoteEscapes = false)
            val headerEnd = if (commentIdx >= 0) commentIdx else line.length
            addStyle(typeStyle, lead, headerEnd)
            if (commentIdx >= 0) addStyle(commentStyle, commentIdx, line.length)
            return@buildAnnotatedString
        }
        val eqIdx = findUnquotedChar(line, '=', hashComments = true, singleQuoteEscapes = false)
        if (eqIdx > 0) {
            addStyle(constantStyle, lead, eqIdx)
            addStyle(punctuationStyle, eqIdx, eqIdx + 1)
            highlightSimpleValues(this, line, eqIdx + 1, hashComments = true, singleQuoteEscapes = false)
        } else {
            highlightSimpleValues(this, line, 0, hashComments = true, singleQuoteEscapes = false)
        }
    }

    private fun highlightIniLine(line: String): AnnotatedString = buildAnnotatedString {
        append(line)
        val trimmed = line.trimStart()
        val lead = line.length - trimmed.length
        if (trimmed.startsWith("#") || trimmed.startsWith(";")) {
            addStyle(commentStyle, 0, line.length)
            return@buildAnnotatedString
        }
        if (trimmed.startsWith("[")) {
            val close = line.indexOf(']', lead + 1)
            val end = if (close >= 0) close + 1 else line.length
            addStyle(typeStyle, lead, end)
            if (end < line.length) {
                val tail = line.substring(end).trimStart()
                if (tail.startsWith("#") || tail.startsWith(";")) {
                    addStyle(commentStyle, end, line.length)
                }
            }
            return@buildAnnotatedString
        }
        val eqIdx = findUnquotedChar(line, '=', hashComments = true, singleQuoteEscapes = true)
        if (eqIdx > 0) {
            addStyle(constantStyle, lead, eqIdx)
            addStyle(punctuationStyle, eqIdx, eqIdx + 1)
            val restStart = eqIdx + 1
            var i = restStart
            while (i < line.length) {
                val c = line[i]
                when {
                    (c == '#' || c == ';') && (i == restStart || line[i - 1].isWhitespace()) -> {
                        addStyle(commentStyle, i, line.length)
                        return@buildAnnotatedString
                    }
                    c == '"' || c == '\'' -> {
                        val end = scanQuoted(line, i, c, allowEscapes = true)
                        addStyle(stringStyle, i, end)
                        i = end
                    }
                    else -> i++
                }
            }
        }
    }

    private fun highlightSimpleValues(
        builder: AnnotatedString.Builder,
        line: String,
        startIndex: Int,
        hashComments: Boolean,
        singleQuoteEscapes: Boolean
    ) {
        val n = line.length
        var i = startIndex
        while (i < n) {
            val c = line[i]
            when {
                hashComments && c == '#' && (i == 0 || line[i - 1].isWhitespace()) -> {
                    builder.addStyle(commentStyle, i, n)
                    return
                }
                c == '"' -> {
                    val end = scanQuoted(line, i, '"', allowEscapes = true)
                    builder.addStyle(stringStyle, i, end)
                    i = end
                }
                c == '\'' -> {
                    val end = if (singleQuoteEscapes) {
                        scanQuoted(line, i, '\'', allowEscapes = true)
                    } else {
                        scanDoubledQuoted(line, i, '\'')
                    }
                    builder.addStyle(stringStyle, i, end)
                    i = end
                }
                (c == '-' && i + 1 < n && line[i + 1].isDigit()) || c.isDigit() -> {
                    val end = scanNumber(line, i)
                    builder.addStyle(constantStyle, i, end)
                    i = end
                }
                c.isLetter() || c == '_' -> {
                    val end = scanIdentifier(line, i)
                    val word = line.substring(i, end)
                    if (word in CONSTANTS) {
                        builder.addStyle(keywordStyle, i, end)
                    }
                    i = end
                }
                c in "[]{},:=" -> {
                    builder.addStyle(punctuationStyle, i, i + 1)
                    i++
                }
                else -> i++
            }
        }
    }

    private fun highlightMarkupLine(line: String, state: BlockState): AnnotatedString = buildAnnotatedString {
        append(line)
        val n = line.length
        var i = 0
        while (i < n) {
            if (state.inXmlComment) {
                val end = line.indexOf("-->", i)
                if (end < 0) {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                addStyle(commentStyle, i, end + 3)
                state.inXmlComment = false
                i = end + 3
                continue
            }
            if (state.inCdata) {
                val end = line.indexOf("]]>", i)
                if (end < 0) {
                    addStyle(stringStyle, i, n)
                    return@buildAnnotatedString
                }
                addStyle(stringStyle, i, end + 3)
                state.inCdata = false
                i = end + 3
                continue
            }
            if (state.inXmlTag) {
                i = scanMarkupTagBody(this, line, i, state)
                continue
            }
            if (line.startsWith("<!--", i)) {
                val end = line.indexOf("-->", i + 4)
                if (end < 0) {
                    addStyle(commentStyle, i, n)
                    state.inXmlComment = true
                    return@buildAnnotatedString
                }
                addStyle(commentStyle, i, end + 3)
                i = end + 3
                continue
            }
            if (line.startsWith("<![CDATA[", i)) {
                val end = line.indexOf("]]>", i + 9)
                if (end < 0) {
                    addStyle(stringStyle, i, n)
                    state.inCdata = true
                    return@buildAnnotatedString
                }
                addStyle(stringStyle, i, end + 3)
                i = end + 3
                continue
            }
            if (line[i] == '<') {
                addStyle(punctuationStyle, i, i + 1)
                var p = i + 1
                if (p < n && (line[p] == '/' || line[p] == '?' || line[p] == '!')) {
                    addStyle(punctuationStyle, p, p + 1)
                    p++
                }
                val nameStart = p
                while (p < n && (line[p].isLetterOrDigit() || line[p] in ":-_.")) p++
                if (p > nameStart) {
                    addStyle(tagStyle, nameStart, p)
                }
                state.inXmlTag = true
                i = scanMarkupTagBody(this, line, p, state)
            } else {
                i++
            }
        }
    }

    private fun scanMarkupTagBody(
        builder: AnnotatedString.Builder,
        line: String,
        start: Int,
        state: BlockState
    ): Int {
        val n = line.length
        var p = start
        while (p < n) {
            val ch = line[p]
            when {
                ch == '>' -> {
                    builder.addStyle(punctuationStyle, p, p + 1)
                    state.inXmlTag = false
                    return p + 1
                }
                ch == '"' || ch == '\'' -> {
                    val end = scanQuoted(line, p, ch, allowEscapes = false)
                    builder.addStyle(stringStyle, p, end)
                    p = end
                }
                ch == '/' || ch == '=' || ch == '?' -> {
                    builder.addStyle(punctuationStyle, p, p + 1)
                    p++
                }
                ch.isLetter() || ch == '_' -> {
                    val attrStart = p
                    while (p < n && (line[p].isLetterOrDigit() || line[p] in ":-_.")) p++
                    builder.addStyle(constantStyle, attrStart, p)
                }
                else -> p++
            }
        }
        return n
    }

    private fun highlightCssLine(
        line: String,
        state: BlockState,
        allowLineComments: Boolean
    ): AnnotatedString = buildAnnotatedString {
        append(line)
        val n = line.length
        var i = 0
        while (i < n) {
            if (state.inBlockComment) {
                val end = line.indexOf("*/", i)
                if (end < 0) {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                addStyle(commentStyle, i, end + 2)
                state.inBlockComment = false
                i = end + 2
                continue
            }
            val c = line[i]
            when {
                c == '/' && i + 1 < n && line[i + 1] == '*' -> {
                    val end = line.indexOf("*/", i + 2)
                    if (end < 0) {
                        addStyle(commentStyle, i, n)
                        state.inBlockComment = true
                        return@buildAnnotatedString
                    }
                    addStyle(commentStyle, i, end + 2)
                    i = end + 2
                }
                allowLineComments && c == '/' && i + 1 < n && line[i + 1] == '/' -> {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                c == '"' || c == '\'' -> {
                    val end = scanQuoted(line, i, c, allowEscapes = true)
                    addStyle(stringStyle, i, end)
                    i = end
                }
                c == '@' -> {
                    val end = scanCssIdent(line, i + 1)
                    addStyle(keywordStyle, i, end)
                    i = end
                }
                c == '#' && i + 1 < n && line[i + 1].isHexDigit() -> {
                    var end = i + 1
                    while (end < n && line[end].isHexDigit()) end++
                    addStyle(constantStyle, i, end)
                    i = end
                }
                (c == '-' && i + 1 < n && line[i + 1].isDigit()) || c.isDigit() -> {
                    var end = scanNumber(line, i)
                    while (end < n && (line[end].isLetter() || line[end] == '%')) end++
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c.isLetter() || c == '-' || c == '_' -> {
                    val end = scanCssIdent(line, i)
                    var look = end
                    while (look < n && line[look].isWhitespace()) look++
                    val isProperty = look < n && line[look] == ':' &&
                        (look + 1 == n || line[look + 1].isWhitespace())
                    val style = when {
                        isProperty -> constantStyle
                        look < n && line[look] == '(' -> functionStyle
                        else -> null
                    }
                    if (style != null) addStyle(style, i, end)
                    i = end
                }
                c in "{}():;," -> {
                    addStyle(punctuationStyle, i, i + 1)
                    i++
                }
                else -> i++
            }
        }
    }

    private fun highlightSqlLine(line: String, state: BlockState): AnnotatedString = buildAnnotatedString {
        append(line)
        val n = line.length
        var i = 0
        while (i < n) {
            if (state.inBlockComment) {
                val end = line.indexOf("*/", i)
                if (end < 0) {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                addStyle(commentStyle, i, end + 2)
                state.inBlockComment = false
                i = end + 2
                continue
            }
            val c = line[i]
            when {
                c == '-' && i + 1 < n && line[i + 1] == '-' -> {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                c == '/' && i + 1 < n && line[i + 1] == '*' -> {
                    val end = line.indexOf("*/", i + 2)
                    if (end < 0) {
                        addStyle(commentStyle, i, n)
                        state.inBlockComment = true
                        return@buildAnnotatedString
                    }
                    addStyle(commentStyle, i, end + 2)
                    i = end + 2
                }
                c == '\'' || c == '"' -> {
                    val end = scanDoubledQuoted(line, i, c)
                    addStyle(stringStyle, i, end)
                    i = end
                }
                c.isDigit() -> {
                    val end = scanNumber(line, i)
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c.isLetter() || c == '_' -> {
                    val end = scanIdentifier(line, i)
                    val word = line.substring(i, end)
                    val lower = word.lowercase(Locale.ROOT)
                    when {
                        lower in SQL_KEYWORDS -> addStyle(keywordStyle, i, end)
                        end < n && line[end] == '(' -> addStyle(functionStyle, i, end)
                    }
                    i = end
                }
                c in "(),;=.+-*/<>!" -> {
                    addStyle(punctuationStyle, i, i + 1)
                    i++
                }
                else -> i++
            }
        }
    }

    private fun highlightShellLine(line: String): AnnotatedString = buildAnnotatedString {
        append(line)
        val n = line.length
        var i = 0
        while (i < n) {
            val c = line[i]
            when {
                c == '#' && (i == 0 || line[i - 1].isWhitespace()) -> {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                c == '\'' -> {
                    val end = scanQuoted(line, i, '\'', allowEscapes = false)
                    addStyle(stringStyle, i, end)
                    i = end
                }
                c == '"' || c == '`' -> {
                    val end = scanQuoted(line, i, c, allowEscapes = true)
                    addStyle(stringStyle, i, end)
                    i = end
                }
                c == '$' -> {
                    val end = scanShellVariableEnd(line, i)
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c == '-' && (i == 0 || line[i - 1].isWhitespace()) && i + 1 < n && (line[i + 1].isLetter() || line[i + 1] == '-') -> {
                    var end = i + 1
                    while (end < n && (line[end].isLetterOrDigit() || line[end] == '-' || line[end] == '_')) end++
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c.isDigit() && (i == 0 || !line[i - 1].isIdentifierPart()) -> {
                    val end = scanNumber(line, i)
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c.isLetter() || c == '_' -> {
                    val end = scanIdentifier(line, i)
                    val word = line.substring(i, end)
                    if (word in SHELL_KEYWORDS) {
                        addStyle(keywordStyle, i, end)
                    } else if (end < n && line[end] == '=') {
                        addStyle(constantStyle, i, end)
                    }
                    i = end
                }
                c in "|&;<>()[]{}" -> {
                    addStyle(punctuationStyle, i, i + 1)
                    i++
                }
                else -> i++
            }
        }
    }

    private fun scanShellVariableEnd(line: String, start: Int): Int {
        val n = line.length
        if (start + 1 >= n) return start + 1
        val next = line[start + 1]
        return when {
            next == '{' -> {
                val close = line.indexOf('}', start + 2)
                if (close >= 0) close + 1 else n
            }
            next == '(' -> {
                var depth = 1
                var p = start + 2
                while (p < n && depth > 0) {
                    when (line[p]) {
                        '(' -> depth++
                        ')' -> depth--
                    }
                    p++
                }
                p
            }
            next in "?$#!@*-0123456789" -> start + 2
            next.isLetter() || next == '_' -> scanIdentifier(line, start + 1)
            else -> start + 1
        }
    }

    private fun highlightCodeLine(
        line: String,
        state: BlockState,
        hashComments: Boolean,
        slashComments: Boolean,
        isRust: Boolean
    ): AnnotatedString = buildAnnotatedString {
        append(line)
        val n = line.length
        var i = 0
        while (i < n) {
            if (state.inBlockComment) {
                val end = line.indexOf("*/", i)
                if (end < 0) {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                addStyle(commentStyle, i, end + 2)
                state.inBlockComment = false
                i = end + 2
                continue
            }
            val activeQuote = state.stringQuote
            if (activeQuote != null) {
                val end = findClosingDelimiter(line, i, activeQuote)
                if (end < 0) {
                    addStyle(stringStyle, i, n)
                    return@buildAnnotatedString
                }
                addStyle(stringStyle, i, end)
                state.stringQuote = null
                i = end
                continue
            }

            val c = line[i]
            when {
                slashComments && c == '/' && i + 1 < n && line[i + 1] == '/' -> {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                slashComments && c == '/' && i + 1 < n && line[i + 1] == '*' -> {
                    val end = line.indexOf("*/", i + 2)
                    if (end < 0) {
                        addStyle(commentStyle, i, n)
                        state.inBlockComment = true
                        return@buildAnnotatedString
                    }
                    addStyle(commentStyle, i, end + 2)
                    i = end + 2
                }
                hashComments && c == '#' -> {
                    addStyle(commentStyle, i, n)
                    return@buildAnnotatedString
                }
                line.startsWith("\"\"\"", i) || line.startsWith("'''", i) -> {
                    val delim = line.substring(i, i + 3)
                    val end = findClosingDelimiter(line, i + 3, delim)
                    if (end < 0) {
                        addStyle(stringStyle, i, n)
                        state.stringQuote = delim
                        return@buildAnnotatedString
                    }
                    addStyle(stringStyle, i, end)
                    i = end
                }
                c == '`' -> {
                    val end = findClosingDelimiter(line, i + 1, "`")
                    if (end < 0) {
                        addStyle(stringStyle, i, n)
                        state.stringQuote = "`"
                        return@buildAnnotatedString
                    }
                    addStyle(stringStyle, i, end)
                    i = end
                }
                isRust && c == '\'' && i + 1 < n && (line[i + 1].isLetter() || line[i + 1] == '_') -> {
                    val identEnd = scanIdentifier(line, i + 1)
                    if (identEnd < n && line[identEnd] == '\'') {
                        addStyle(stringStyle, i, identEnd + 1)
                        i = identEnd + 1
                    } else {
                        addStyle(typeStyle, i, identEnd)
                        i = identEnd
                    }
                }
                c == '"' || c == '\'' -> {
                    val end = scanQuoted(line, i, c, allowEscapes = true)
                    addStyle(stringStyle, i, end)
                    i = end
                }
                c == '@' && i + 1 < n && (line[i + 1].isLetter() || line[i + 1] == '_') -> {
                    val end = scanIdentifier(line, i + 1)
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c.isDigit() && (i == 0 || !line[i - 1].isIdentifierPart()) -> {
                    val end = scanNumber(line, i)
                    addStyle(constantStyle, i, end)
                    i = end
                }
                c.isLetter() || c == '_' -> {
                    val end = scanIdentifier(line, i)
                    val word = line.substring(i, end)
                    val afterDot = prevNonWhitespace(line, i) == '.'
                    val isPascalType = word.length > 1 && word[0].isUpperCase() && word.any { it.isLowerCase() }
                    val isScreamingConst = word.length > 1 && word.all { it.isUpperCase() || it.isDigit() || it == '_' }
                    val style = when {
                        !afterDot && word in COMMON_KEYWORDS -> keywordStyle
                        word in CONSTANTS -> constantStyle
                        word in BUILTIN_TYPES -> typeStyle
                        isPascalType -> typeStyle
                        end < n && line[end] == '(' -> functionStyle
                        isScreamingConst -> constantStyle
                        else -> null
                    }
                    if (style != null) addStyle(style, i, end)
                    i = end
                }
                c in "()[]{}.,;:=+-*/%&|^!~<>?" -> {
                    addStyle(punctuationStyle, i, i + 1)
                    i++
                }
                else -> i++
            }
        }
    }

    private fun prevNonWhitespace(line: String, index: Int): Char? {
        var p = index - 1
        while (p >= 0) {
            if (!line[p].isWhitespace()) return line[p]
            p--
        }
        return null
    }

    private fun scanQuoted(line: String, start: Int, quote: Char, allowEscapes: Boolean): Int {
        val n = line.length
        var i = start + 1
        while (i < n) {
            val c = line[i]
            if (allowEscapes && c == '\\' && i + 1 < n) {
                i += 2
                continue
            }
            if (c == quote) return i + 1
            i++
        }
        return n
    }

    private fun scanDoubledQuoted(line: String, start: Int, quote: Char): Int {
        val n = line.length
        var i = start + 1
        while (i < n) {
            if (line[i] == quote) {
                if (i + 1 < n && line[i + 1] == quote) {
                    i += 2
                    continue
                }
                return i + 1
            }
            i++
        }
        return n
    }

    private fun findClosingDelimiter(line: String, start: Int, delim: String): Int {
        val n = line.length
        var i = start
        while (i < n) {
            if (line[i] == '\\' && i + 1 < n) {
                i += 2
                continue
            }
            if (line.startsWith(delim, i)) {
                return i + delim.length
            }
            i++
        }
        return -1
    }

    private fun scanNumber(line: String, start: Int): Int {
        val n = line.length
        var i = start
        if (i < n && line[i] == '-') i++
        if (i + 1 < n && line[i] == '0') {
            when (line[i + 1]) {
                'x', 'X' -> {
                    i += 2
                    while (i < n && (line[i].isHexDigit() || line[i] == '_')) i++
                    return consumeNumericSuffix(line, i)
                }
                'b', 'B' -> {
                    i += 2
                    while (i < n && (line[i] == '0' || line[i] == '1' || line[i] == '_')) i++
                    return consumeNumericSuffix(line, i)
                }
                'o', 'O' -> {
                    i += 2
                    while (i < n && (line[i] in '0'..'7' || line[i] == '_')) i++
                    return consumeNumericSuffix(line, i)
                }
            }
        }
        while (i < n && (line[i].isDigit() || line[i] == '_')) i++
        if (i + 1 < n && line[i] == '.' && line[i + 1].isDigit()) {
            i++
            while (i < n && (line[i].isDigit() || line[i] == '_')) i++
        }
        if (i < n && (line[i] == 'e' || line[i] == 'E')) {
            var exp = i + 1
            if (exp < n && (line[exp] == '+' || line[exp] == '-')) exp++
            if (exp < n && line[exp].isDigit()) {
                i = exp
                while (i < n && (line[i].isDigit() || line[i] == '_')) i++
            }
        }
        return consumeNumericSuffix(line, i)
    }

    private fun consumeNumericSuffix(line: String, index: Int): Int {
        val n = line.length
        if (index >= n) return index
        return when {
            index + 1 < n && (line[index] == 'u' || line[index] == 'U') && (line[index + 1] == 'l' || line[index + 1] == 'L') -> index + 2
            line[index] in "lLfFdDuU" -> index + 1
            else -> index
        }
    }

    private fun scanIdentifier(line: String, start: Int): Int {
        val n = line.length
        var i = start
        while (i < n && line[i].isIdentifierPart()) i++
        return i
    }

    private fun scanCssIdent(line: String, start: Int): Int {
        val n = line.length
        var i = start
        while (i < n && (line[i].isLetterOrDigit() || line[i] == '-' || line[i] == '_')) i++
        return i
    }

    private fun findUnquotedChar(
        line: String,
        target: Char,
        hashComments: Boolean,
        singleQuoteEscapes: Boolean
    ): Int {
        var quote: Char? = null
        var i = 0
        while (i < line.length) {
            val c = line[i]
            if (quote != null) {
                if (c == '\\' && i + 1 < line.length && (quote == '"' || singleQuoteEscapes)) {
                    i += 2
                    continue
                }
                if (c == quote) quote = null
            } else {
                if (hashComments && c == '#' && (i == 0 || line[i - 1].isWhitespace())) {
                    return if (target == '#') i else -1
                }
                if (c == '"' || c == '\'') quote = c
                else if (c == target) return i
            }
            i++
        }
        return -1
    }

    private fun Char.isIdentifierPart(): Boolean = isLetterOrDigit() || this == '_'

    private fun Char.isHexDigit(): Boolean = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'
}
