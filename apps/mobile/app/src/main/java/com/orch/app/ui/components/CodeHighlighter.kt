package com.orch.app.ui.components

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import com.orch.app.ui.theme.OrchSyntaxComment
import com.orch.app.ui.theme.OrchSyntaxConstant
import com.orch.app.ui.theme.OrchSyntaxFunction
import com.orch.app.ui.theme.OrchSyntaxKeyword
import com.orch.app.ui.theme.OrchSyntaxPunctuation
import com.orch.app.ui.theme.OrchSyntaxString
import com.orch.app.ui.theme.OrchSyntaxTag
import com.orch.app.ui.theme.OrchSyntaxType

private val CommentStyle = SpanStyle(color = OrchSyntaxComment)
private val KeywordStyle = SpanStyle(color = OrchSyntaxKeyword)
private val StringStyle = SpanStyle(color = OrchSyntaxString)
private val FunctionStyle = SpanStyle(color = OrchSyntaxFunction)
private val ConstantStyle = SpanStyle(color = OrchSyntaxConstant)
private val TypeStyle = SpanStyle(color = OrchSyntaxType)
private val TagStyle = SpanStyle(color = OrchSyntaxTag)
private val PunctuationStyle = SpanStyle(color = OrchSyntaxPunctuation)

private enum class SyntaxLanguage {
    C_LIKE,
    PYTHON,
    SHELL,
    JSON,
    YAML,
    TOML,
    MARKUP,
    CSS,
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
    "i64", "i128", "int", "isize", "long", "never", "number", "object", "short", "str", "string",
    "symbol", "u8", "u16", "u32", "u64", "u128", "uint", "unknown", "usize", "void", "Int", "Long",
    "Double", "Float", "Boolean", "String", "Unit", "Nothing", "Any", "Byte", "Short", "Char",
    "List", "Map", "Set", "Sequence", "Array", "Pair", "Triple", "Result", "Flow", "StateFlow",
    "MutableStateFlow", "Modifier", "Color", "Dp", "TextStyle", "AnnotatedString", "Promise",
    "Record", "Partial", "Required", "Readonly", "Pick", "Omit"
)

fun highlightCodeBlock(code: String, language: String?): AnnotatedString {
    val normalized = code.replace("\r\n", "\n").replace('\r', '\n').replace("\t", "    ")
    if (normalized.isEmpty()) return AnnotatedString("")
    val lang = resolveLanguage(language)
    val lines = highlightNormalizedLines(normalized.split('\n'), lang)
    return buildAnnotatedString {
        lines.forEachIndexed { index, line ->
            if (index > 0) append('\n')
            append(line)
        }
    }
}

fun highlightCodeLines(code: String, fileName: String): List<AnnotatedString> {
    val normalized = code.replace("\r\n", "\n").replace('\r', '\n').replace("\t", "    ")
    val lang = resolveLanguageFromFileName(fileName)
    val rawLines = normalized.split('\n')
    return highlightNormalizedLines(rawLines, lang).ifEmpty { listOf(AnnotatedString("")) }
}

private fun resolveLanguageFromFileName(fileName: String): SyntaxLanguage {
    val base = fileName.substringAfterLast('/').lowercase()
    return when {
        base == "dockerfile" || base.startsWith("dockerfile.") -> SyntaxLanguage.SHELL
        base == "makefile" || base == "gnumakefile" -> SyntaxLanguage.SHELL
        base.startsWith(".env") -> SyntaxLanguage.SHELL
        else -> resolveLanguage(base.substringAfterLast('.', ""))
    }
}

private fun resolveLanguage(hint: String?): SyntaxLanguage {
    val key = hint?.trim()?.lowercase()?.removePrefix(".") ?: return SyntaxLanguage.C_LIKE
    return when (key) {
        "", "txt", "text", "plain", "log" -> SyntaxLanguage.PLAIN
        "kt", "kts", "kotlin", "java", "js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx",
        "c", "h", "cc", "cpp", "cxx", "hpp", "cs", "csharp", "go", "rs", "rust", "swift",
        "dart", "scala", "groovy", "gradle", "php", "zig", "proto", "graphql", "gql", "sol",
        "svelte", "vue", "astro", "prisma", "hcl", "tf", "terraform" -> SyntaxLanguage.C_LIKE
        "py", "python", "rb", "ruby", "r", "pl", "perl", "ex", "exs", "elixir" -> SyntaxLanguage.PYTHON
        "sh", "bash", "zsh", "shell", "shellscript", "fish", "ps1", "powershell",
        "dockerfile", "docker", "makefile", "make", "env" -> SyntaxLanguage.SHELL
        "json", "jsonc", "json5", "arb" -> SyntaxLanguage.JSON
        "yaml", "yml" -> SyntaxLanguage.YAML
        "toml", "ini", "cfg", "conf", "properties" -> SyntaxLanguage.TOML
        "xml", "html", "htm", "svg", "xhtml", "plist", "xaml" -> SyntaxLanguage.MARKUP
        "css", "scss", "sass", "less" -> SyntaxLanguage.CSS
        "sql", "psql", "sqlite" -> SyntaxLanguage.SQL
        "diff", "patch" -> SyntaxLanguage.DIFF
        "md", "markdown", "mdx" -> SyntaxLanguage.MARKDOWN
        else -> SyntaxLanguage.C_LIKE
    }
}

private data class BlockState(
    var inBlockComment: Boolean = false,
    var inXmlComment: Boolean = false,
    var stringQuote: String? = null
)

private fun highlightNormalizedLines(
    lines: List<String>,
    lang: SyntaxLanguage
): List<AnnotatedString> {
    if (lang == SyntaxLanguage.PLAIN) {
        return lines.map { AnnotatedString(it) }
    }
    val state = BlockState()
    return lines.map { line ->
        when (lang) {
            SyntaxLanguage.DIFF -> highlightDiffLine(line)
            SyntaxLanguage.MARKDOWN -> highlightMarkdownLine(line)
            SyntaxLanguage.JSON -> highlightJsonLine(line)
            SyntaxLanguage.YAML -> highlightYamlLine(line)
            SyntaxLanguage.TOML -> highlightTomlLine(line)
            SyntaxLanguage.MARKUP -> highlightMarkupLine(line, state)
            SyntaxLanguage.CSS -> highlightCssLine(line, state)
            SyntaxLanguage.SQL -> highlightSqlLine(line, state)
            SyntaxLanguage.SHELL -> highlightShellLine(line)
            SyntaxLanguage.PYTHON -> highlightCodeLine(line, state, hashComments = true, slashComments = false)
            SyntaxLanguage.C_LIKE -> highlightCodeLine(line, state, hashComments = false, slashComments = true)
            SyntaxLanguage.PLAIN -> AnnotatedString(line)
        }
    }
}

private fun highlightDiffLine(line: String): AnnotatedString = buildAnnotatedString {
    append(line)
    val style = when {
        line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") -> TypeStyle
        line.startsWith("@@") -> FunctionStyle
        line.startsWith("+") -> TagStyle
        line.startsWith("-") -> KeywordStyle
        else -> null
    }
    if (style != null) addStyle(style, 0, line.length)
}

private fun highlightMarkdownLine(line: String): AnnotatedString = buildAnnotatedString {
    append(line)
    val trimmed = line.trimStart()
    when {
        trimmed.startsWith("#") -> addStyle(TagStyle, 0, line.length)
        trimmed.startsWith("```") || trimmed.startsWith("~~~") -> addStyle(CommentStyle, 0, line.length)
        trimmed.startsWith(">") -> addStyle(CommentStyle, 0, line.length)
        trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("+ ") -> {
            val idx = line.indexOfFirst { !it.isWhitespace() }
            if (idx >= 0) addStyle(KeywordStyle, idx, idx + 1)
        }
    }
    var i = 0
    while (i < line.length) {
        if (line[i] == '`') {
            val end = line.indexOf('`', i + 1)
            if (end > i) {
                addStyle(StringStyle, i, end + 1)
                i = end + 1
                continue
            }
        }
        i++
    }
}

private fun highlightJsonLine(line: String): AnnotatedString = buildAnnotatedString {
    append(line)
    val n = line.length
    var i = 0
    while (i < n) {
        val c = line[i]
        when {
            c == '/' && i + 1 < n && line[i + 1] == '/' -> {
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            c == '"' -> {
                val end = scanQuoted(line, i, '"')
                var look = end
                while (look < n && line[look].isWhitespace()) look++
                val isKey = look < n && line[look] == ':'
                addStyle(if (isKey) ConstantStyle else StringStyle, i, end)
                i = end
            }
            c == '-' && i + 1 < n && line[i + 1].isDigit() || c.isDigit() -> {
                val end = scanNumber(line, i)
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isLetter() -> {
                val end = scanIdentifier(line, i)
                val word = line.substring(i, end)
                if (word == "true" || word == "false" || word == "null") {
                    addStyle(KeywordStyle, i, end)
                }
                i = end
            }
            c in "{}[],:" -> {
                addStyle(PunctuationStyle, i, i + 1)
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
        addStyle(CommentStyle, 0, n)
        return@buildAnnotatedString
    }
    if (trimmed == "---" || trimmed == "...") {
        addStyle(PunctuationStyle, 0, n)
        return@buildAnnotatedString
    }
    val colonIdx = findUnquotedChar(line, ':')
    val keyEnd = if (colonIdx > 0 && (colonIdx + 1 == n || line[colonIdx + 1].isWhitespace())) colonIdx else -1
    if (keyEnd > 0) {
        val start = line.indexOfFirst { !it.isWhitespace() && it != '-' }.coerceAtLeast(0)
        if (start < keyEnd) {
            addStyle(ConstantStyle, start, keyEnd)
        }
        addStyle(PunctuationStyle, keyEnd, keyEnd + 1)
    }
    val valueStart = if (keyEnd >= 0) keyEnd + 1 else 0
    highlightSimpleValues(this, line, valueStart, hashComments = true)
}

private fun highlightTomlLine(line: String): AnnotatedString = buildAnnotatedString {
    append(line)
    val trimmed = line.trimStart()
    val lead = line.length - trimmed.length
    if (trimmed.startsWith("#")) {
        addStyle(CommentStyle, 0, line.length)
        return@buildAnnotatedString
    }
    if (trimmed.startsWith("[")) {
        val commentIdx = findUnquotedChar(line, '#')
        val headerEnd = if (commentIdx >= 0) commentIdx else line.length
        addStyle(TypeStyle, lead, headerEnd)
        if (commentIdx >= 0) addStyle(CommentStyle, commentIdx, line.length)
        return@buildAnnotatedString
    }
    val eqIdx = findUnquotedChar(line, '=')
    if (eqIdx > 0) {
        addStyle(ConstantStyle, lead, eqIdx)
        addStyle(PunctuationStyle, eqIdx, eqIdx + 1)
        highlightSimpleValues(this, line, eqIdx + 1, hashComments = true)
    } else {
        highlightSimpleValues(this, line, 0, hashComments = true)
    }
}

private fun highlightSimpleValues(
    builder: AnnotatedString.Builder,
    line: String,
    startIndex: Int,
    hashComments: Boolean
) {
    val n = line.length
    var i = startIndex
    while (i < n) {
        val c = line[i]
        when {
            hashComments && c == '#' && (i == 0 || line[i - 1].isWhitespace()) -> {
                builder.addStyle(CommentStyle, i, n)
                return
            }
            c == '"' || c == '\'' -> {
                val end = scanQuoted(line, i, c)
                builder.addStyle(StringStyle, i, end)
                i = end
            }
            (c == '-' && i + 1 < n && line[i + 1].isDigit()) || c.isDigit() -> {
                val end = scanNumber(line, i)
                builder.addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isLetter() || c == '_' -> {
                val end = scanIdentifier(line, i)
                val word = line.substring(i, end)
                if (word in CONSTANTS) {
                    builder.addStyle(KeywordStyle, i, end)
                }
                i = end
            }
            c in "[]{},:=" -> {
                builder.addStyle(PunctuationStyle, i, i + 1)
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
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            addStyle(CommentStyle, i, end + 3)
            state.inXmlComment = false
            i = end + 3
            continue
        }
        if (line.startsWith("<!--", i)) {
            val end = line.indexOf("-->", i + 4)
            if (end < 0) {
                addStyle(CommentStyle, i, n)
                state.inXmlComment = true
                return@buildAnnotatedString
            }
            addStyle(CommentStyle, i, end + 3)
            i = end + 3
            continue
        }
        if (line[i] == '<') {
            val close = line.indexOf('>', i + 1)
            val tagEnd = if (close >= 0) close + 1 else n
            addStyle(PunctuationStyle, i, i + 1)
            var p = i + 1
            if (p < tagEnd && (line[p] == '/' || line[p] == '?' || line[p] == '!')) {
                addStyle(PunctuationStyle, p, p + 1)
                p++
            }
            val nameStart = p
            while (p < tagEnd && (line[p].isLetterOrDigit() || line[p] in ":-_.")) p++
            if (p > nameStart) {
                addStyle(TagStyle, nameStart, p)
            }
            while (p < tagEnd) {
                val ch = line[p]
                when {
                    ch == '"' || ch == '\'' -> {
                        val end = scanQuoted(line, p, ch).coerceAtMost(tagEnd)
                        addStyle(StringStyle, p, end)
                        p = end
                    }
                    ch == '/' || ch == '=' || ch == '>' || ch == '?' -> {
                        addStyle(PunctuationStyle, p, p + 1)
                        p++
                    }
                    ch.isLetter() || ch == '_' -> {
                        val attrStart = p
                        while (p < tagEnd && (line[p].isLetterOrDigit() || line[p] in ":-_.")) p++
                        addStyle(ConstantStyle, attrStart, p)
                    }
                    else -> p++
                }
            }
            i = tagEnd
        } else {
            i++
        }
    }
}

private fun highlightCssLine(line: String, state: BlockState): AnnotatedString = buildAnnotatedString {
    append(line)
    val n = line.length
    var i = 0
    while (i < n) {
        if (state.inBlockComment) {
            val end = line.indexOf("*/", i)
            if (end < 0) {
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            addStyle(CommentStyle, i, end + 2)
            state.inBlockComment = false
            i = end + 2
            continue
        }
        val c = line[i]
        when {
            c == '/' && i + 1 < n && line[i + 1] == '*' -> {
                val end = line.indexOf("*/", i + 2)
                if (end < 0) {
                    addStyle(CommentStyle, i, n)
                    state.inBlockComment = true
                    return@buildAnnotatedString
                }
                addStyle(CommentStyle, i, end + 2)
                i = end + 2
            }
            c == '/' && i + 1 < n && line[i + 1] == '/' -> {
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            c == '"' || c == '\'' -> {
                val end = scanQuoted(line, i, c)
                addStyle(StringStyle, i, end)
                i = end
            }
            c == '@' -> {
                val end = scanCssIdent(line, i + 1)
                addStyle(KeywordStyle, i, end)
                i = end
            }
            c == '#' && i + 1 < n && line[i + 1].isHexDigit() -> {
                var end = i + 1
                while (end < n && line[end].isHexDigit()) end++
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isDigit() -> {
                var end = scanNumber(line, i)
                while (end < n && (line[end].isLetter() || line[end] == '%')) end++
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isLetter() || c == '-' || c == '_' -> {
                val end = scanCssIdent(line, i)
                var look = end
                while (look < n && line[look].isWhitespace()) look++
                val style = when {
                    look < n && line[look] == ':' -> ConstantStyle
                    look < n && line[look] == '(' -> FunctionStyle
                    else -> null
                }
                if (style != null) addStyle(style, i, end)
                i = end
            }
            c in "{}():;," -> {
                addStyle(PunctuationStyle, i, i + 1)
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
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            addStyle(CommentStyle, i, end + 2)
            state.inBlockComment = false
            i = end + 2
            continue
        }
        val c = line[i]
        when {
            c == '-' && i + 1 < n && line[i + 1] == '-' -> {
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            c == '/' && i + 1 < n && line[i + 1] == '*' -> {
                val end = line.indexOf("*/", i + 2)
                if (end < 0) {
                    addStyle(CommentStyle, i, n)
                    state.inBlockComment = true
                    return@buildAnnotatedString
                }
                addStyle(CommentStyle, i, end + 2)
                i = end + 2
            }
            c == '\'' || c == '"' -> {
                val end = scanQuoted(line, i, c)
                addStyle(StringStyle, i, end)
                i = end
            }
            c.isDigit() -> {
                val end = scanNumber(line, i)
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isLetter() || c == '_' -> {
                val end = scanIdentifier(line, i)
                val word = line.substring(i, end)
                val lower = word.lowercase()
                when {
                    lower in SQL_KEYWORDS -> addStyle(KeywordStyle, i, end)
                    end < n && line[end] == '(' -> addStyle(FunctionStyle, i, end)
                }
                i = end
            }
            c in "(),;=.+-*/<>!" -> {
                addStyle(PunctuationStyle, i, i + 1)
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
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            c == '"' || c == '\'' || c == '`' -> {
                val end = scanQuoted(line, i, c)
                addStyle(StringStyle, i, end)
                i = end
            }
            c == '$' -> {
                val end = if (i + 1 < n && line[i + 1] == '{') {
                    val close = line.indexOf('}', i + 2)
                    if (close >= 0) close + 1 else n
                } else {
                    scanIdentifier(line, i + 1)
                }
                addStyle(ConstantStyle, i, end.coerceAtLeast(i + 1))
                i = end.coerceAtLeast(i + 1)
            }
            c == '-' && (i == 0 || line[i - 1].isWhitespace()) && i + 1 < n && (line[i + 1].isLetter() || line[i + 1] == '-') -> {
                var end = i + 1
                while (end < n && (line[end].isLetterOrDigit() || line[end] == '-' || line[end] == '_')) end++
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isDigit() && (i == 0 || !line[i - 1].isIdentifierPart()) -> {
                val end = scanNumber(line, i)
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isLetter() || c == '_' -> {
                val end = scanIdentifier(line, i)
                val word = line.substring(i, end)
                if (word in SHELL_KEYWORDS) {
                    addStyle(KeywordStyle, i, end)
                } else if (end < n && line[end] == '=') {
                    addStyle(ConstantStyle, i, end)
                }
                i = end
            }
            c in "|&;<>()[]{}" -> {
                addStyle(PunctuationStyle, i, i + 1)
                i++
            }
            else -> i++
        }
    }
}

private fun highlightCodeLine(
    line: String,
    state: BlockState,
    hashComments: Boolean,
    slashComments: Boolean
): AnnotatedString = buildAnnotatedString {
    append(line)
    val n = line.length
    var i = 0
    while (i < n) {
        if (state.inBlockComment) {
            val end = line.indexOf("*/", i)
            if (end < 0) {
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            addStyle(CommentStyle, i, end + 2)
            state.inBlockComment = false
            i = end + 2
            continue
        }
        val activeQuote = state.stringQuote
        if (activeQuote != null) {
            val end = findClosingDelimiter(line, i, activeQuote)
            if (end < 0) {
                addStyle(StringStyle, i, n)
                return@buildAnnotatedString
            }
            addStyle(StringStyle, i, end)
            state.stringQuote = null
            i = end
            continue
        }

        val c = line[i]
        when {
            slashComments && c == '/' && i + 1 < n && line[i + 1] == '/' -> {
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            slashComments && c == '/' && i + 1 < n && line[i + 1] == '*' -> {
                val end = line.indexOf("*/", i + 2)
                if (end < 0) {
                    addStyle(CommentStyle, i, n)
                    state.inBlockComment = true
                    return@buildAnnotatedString
                }
                addStyle(CommentStyle, i, end + 2)
                i = end + 2
            }
            hashComments && c == '#' -> {
                addStyle(CommentStyle, i, n)
                return@buildAnnotatedString
            }
            line.startsWith("\"\"\"", i) || line.startsWith("'''", i) -> {
                val delim = line.substring(i, i + 3)
                val end = findClosingDelimiter(line, i + 3, delim)
                if (end < 0) {
                    addStyle(StringStyle, i, n)
                    state.stringQuote = delim
                    return@buildAnnotatedString
                }
                addStyle(StringStyle, i, end)
                i = end
            }
            c == '`' -> {
                val end = findClosingDelimiter(line, i + 1, "`")
                if (end < 0) {
                    addStyle(StringStyle, i, n)
                    state.stringQuote = "`"
                    return@buildAnnotatedString
                }
                addStyle(StringStyle, i, end)
                i = end
            }
            c == '"' || c == '\'' -> {
                val end = scanQuoted(line, i, c)
                addStyle(StringStyle, i, end)
                i = end
            }
            c == '@' && i + 1 < n && (line[i + 1].isLetter() || line[i + 1] == '_') -> {
                val end = scanIdentifier(line, i + 1)
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isDigit() && (i == 0 || !line[i - 1].isIdentifierPart()) -> {
                val end = scanNumber(line, i)
                addStyle(ConstantStyle, i, end)
                i = end
            }
            c.isLetter() || c == '_' -> {
                val end = scanIdentifier(line, i)
                val word = line.substring(i, end)
                val style = when {
                    word in COMMON_KEYWORDS -> KeywordStyle
                    word in CONSTANTS -> ConstantStyle
                    word in BUILTIN_TYPES -> TypeStyle
                    end < n && line[end] == '(' -> FunctionStyle
                    word.length > 1 && word[0].isUpperCase() && word.any { it.isLowerCase() } -> TypeStyle
                    word.length > 1 && word.all { it.isUpperCase() || it.isDigit() || it == '_' } -> ConstantStyle
                    else -> null
                }
                if (style != null) addStyle(style, i, end)
                i = end
            }
            c in "()[]{}.,;:=+-*/%&|^!~<>?" -> {
                addStyle(PunctuationStyle, i, i + 1)
                i++
            }
            else -> i++
        }
    }
}

private fun scanQuoted(line: String, start: Int, quote: Char): Int {
    val n = line.length
    var i = start + 1
    while (i < n) {
        val c = line[i]
        if (c == '\\' && i + 1 < n) {
            i += 2
            continue
        }
        if (c == quote) return i + 1
        i++
    }
    return n
}

private fun findClosingDelimiter(line: String, start: Int, delim: String): Int {
    val n = line.length
    var i = start
    while (i < n) {
        if (line[i] == '\\' && i + 1 < n && delim.length == 1) {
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
    if (i + 1 < n && line[i] == '0' && (line[i + 1] == 'x' || line[i + 1] == 'X' || line[i + 1] == 'b' || line[i + 1] == 'B')) {
        i += 2
        while (i < n && (line[i].isHexDigit() || line[i] == '_')) i++
        return i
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
    while (i < n && line[i] in "lLfFdDuU") i++
    return i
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

private fun findUnquotedChar(line: String, target: Char): Int {
    var quote: Char? = null
    var i = 0
    while (i < line.length) {
        val c = line[i]
        if (quote != null) {
            if (c == '\\' && i + 1 < line.length) {
                i += 2
                continue
            }
            if (c == quote) quote = null
        } else {
            if (c == '"' || c == '\'') quote = c
            else if (c == target) return i
        }
        i++
    }
    return -1
}

private fun Char.isIdentifierPart(): Boolean = isLetterOrDigit() || this == '_'

private fun Char.isHexDigit(): Boolean = this in '0'..'9' || this in 'a'..'f' || this in 'A'..'F'
