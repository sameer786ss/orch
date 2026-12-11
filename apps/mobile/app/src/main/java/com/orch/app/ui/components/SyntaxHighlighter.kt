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
import java.util.Locale

private val StyleComment = SpanStyle(color = OrchSyntaxComment)
private val StyleKeyword = SpanStyle(color = OrchSyntaxKeyword)
private val StyleString = SpanStyle(color = OrchSyntaxString)
private val StyleFunction = SpanStyle(color = OrchSyntaxFunction)
private val StyleConstant = SpanStyle(color = OrchSyntaxConstant)
private val StyleType = SpanStyle(color = OrchSyntaxType)
private val StyleTag = SpanStyle(color = OrchSyntaxTag)
private val StylePunctuation = SpanStyle(color = OrchSyntaxPunctuation)

private val Keywords = setOf(
    "abstract", "actual", "annotation", "as", "async", "await", "break", "by", "case", "catch",
    "chan", "class", "companion", "const", "constructor", "continue", "crate",
    "data", "def", "default", "defer", "del", "delete", "do", "dyn", "elif", "else", "enum",
    "except", "expect", "export", "extends", "extern", "fallthrough", "final", "finally", "fn",
    "for", "from", "fun", "func", "function", "get", "global", "go", "goto", "guard", "if",
    "impl", "implements", "import", "in", "infix", "init", "inline", "inner", "instanceof",
    "interface", "internal", "is", "keyof", "lambda", "lateinit", "let", "loop", "macro_rules",
    "match", "mod", "move", "mut", "namespace", "native", "new", "noinline", "nonlocal", "not",
    "object", "open", "operator", "or", "out", "override", "package", "pass", "private",
    "protected", "pub", "public", "raise", "readonly", "ref", "reified", "return", "satisfies",
    "sealed", "select", "set", "static", "struct", "super", "suspend", "switch", "synchronized",
    "tailrec", "then", "throw", "throws", "trait", "try", "type", "typealias", "typeof",
    "union", "unsafe", "use", "val", "var", "vararg", "virtual", "volatile", "when", "where",
    "while", "with", "yield", "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE",
    "SET", "DELETE", "CREATE", "TABLE", "DROP", "ALTER", "INDEX", "JOIN", "LEFT", "RIGHT",
    "INNER", "OUTER", "ON", "AS", "AND", "OR", "NOT", "NULL", "IS", "IN", "EXISTS", "ORDER",
    "BY", "GROUP", "HAVING", "LIMIT", "OFFSET", "UNION", "ALL", "DISTINCT", "CASE", "WHEN",
    "THEN", "ELSE", "END", "PRIMARY", "KEY", "FOREIGN", "REFERENCES", "DEFAULT", "CONSTRAINT"
)

private val Literals = setOf(
    "true", "false", "null", "nil", "None", "True", "False", "undefined", "NaN", "Infinity",
    "self", "Self", "this", "super", "it", "Ok", "Err", "Some"
)

private val BuiltinTypes = setOf(
    "any", "bool", "boolean", "byte", "char", "double", "f32", "f64", "float", "i8", "i16",
    "i32", "i64", "i128", "int", "isize", "long", "never", "number", "short", "str", "string",
    "u8", "u16", "u32", "u64", "u128", "uint", "ulong", "unknown", "ushort", "usize", "void",
    "Any", "Boolean", "Byte", "Char", "Double", "Float", "Int", "Long", "Nothing", "Short",
    "String", "Unit", "Array", "List", "Map", "Set", "Sequence", "Iterable", "Collection",
    "MutableList", "MutableMap", "MutableSet", "Pair", "Triple", "Result", "Option", "Vec",
    "Box", "Arc", "Rc", "HashMap", "HashSet", "BTreeMap", "BTreeSet", "Cow", "Pin", "Future",
    "Stream", "Promise", "Record", "Partial", "Required", "Readonly", "Pick", "Omit"
)

private val HashCommentExts = setOf(
    "py", "sh", "bash", "zsh", "yml", "yaml", "toml", "ini", "env", "conf", "rb", "pl", "r",
    "makefile", "mk", "dockerfile", "tf", "hcl", "graphql", "gql"
)

private val MarkupExts = setOf("html", "htm", "xml", "svg", "xhtml")
private val DiffExts = setOf("diff", "patch")
private val ConfigKeyExts = setOf("json", "jsonc", "yml", "yaml", "toml", "ini", "env")

private enum class MultilineState {
    None,
    BlockComment,
    HtmlComment,
    TripleDoubleQuote,
    TripleSingleQuote,
    BacktickString
}

fun highlightCodeLines(text: String, fileName: String): List<AnnotatedString> {
    val cleanName = fileName.trim().lowercase(Locale.ROOT)
    val ext = when {
        cleanName == "dockerfile" || cleanName.startsWith("dockerfile.") -> "dockerfile"
        cleanName == "makefile" || cleanName == "gnumakefile" -> "makefile"
        cleanName.startsWith(".env") -> "env"
        else -> cleanName.substringAfterLast('.', "")
    }
    val rawLines = text.lineSequence().map { it.trimEnd('\r').replace("\t", "    ") }.toList()
    if (rawLines.isEmpty()) return listOf(AnnotatedString(""))

    var state = MultilineState.None
    return rawLines.map { line ->
        val (annotated, nextState) = highlightSingleLine(line, ext, state)
        state = nextState
        annotated
    }
}

fun highlightCodeBlock(text: String, language: String?): AnnotatedString {
    val fileName = languageToFileName(language)
    val lines = highlightCodeLines(text, fileName)
    return buildAnnotatedString {
        lines.forEachIndexed { index, line ->
            if (index > 0) append('\n')
            append(line)
        }
    }
}

private fun languageToFileName(language: String?): String {
    val normalized = language?.trim()?.lowercase(Locale.ROOT).orEmpty()
    return when (normalized) {
        "kotlin", "kt", "kts" -> "code.kt"
        "java" -> "code.java"
        "rust", "rs" -> "code.rs"
        "typescript", "ts", "tsx" -> "code.ts"
        "javascript", "js", "jsx", "mjs", "cjs" -> "code.js"
        "python", "py" -> "code.py"
        "go", "golang" -> "code.go"
        "c", "h" -> "code.c"
        "cpp", "c++", "cc", "cxx", "hpp" -> "code.cpp"
        "csharp", "cs", "c#" -> "code.cs"
        "swift" -> "code.swift"
        "ruby", "rb" -> "code.rb"
        "php" -> "code.php"
        "sql", "postgres", "postgresql", "mysql", "sqlite" -> "code.sql"
        "sh", "bash", "zsh", "shell", "console" -> "code.sh"
        "json", "jsonc", "json5" -> "code.json"
        "yaml", "yml" -> "code.yaml"
        "toml" -> "code.toml"
        "xml", "svg" -> "code.xml"
        "html", "htm" -> "code.html"
        "css", "scss", "sass", "less" -> "code.css"
        "dockerfile", "docker" -> "dockerfile"
        "makefile", "make" -> "makefile"
        "diff", "patch" -> "code.diff"
        "env", "dotenv" -> ".env"
        "ini", "conf", "properties" -> "code.ini"
        "graphql", "gql" -> "code.graphql"
        "terraform", "tf", "hcl" -> "code.tf"
        "" -> ""
        else -> "code.$normalized"
    }
}

private fun highlightSingleLine(
    line: String,
    ext: String,
    initialState: MultilineState
): Pair<AnnotatedString, MultilineState> {
    if (line.isEmpty()) return AnnotatedString("") to initialState

    if (ext in DiffExts) {
        val style = when {
            line.startsWith("+++") || line.startsWith("---") -> StyleConstant
            line.startsWith("+") -> StyleTag
            line.startsWith("-") -> StyleKeyword
            line.startsWith("@@") -> StyleFunction
            else -> null
        }
        return buildAnnotatedString {
            append(line)
            if (style != null) addStyle(style, 0, line.length)
        } to initialState
    }

    if (ext in MarkupExts) {
        return highlightMarkupLine(line, initialState)
    }

    var state = initialState
    val n = line.length
    val useHashComment = ext in HashCommentExts
    val useSqlComment = ext == "sql"
    val isConfig = ext in ConfigKeyExts

    val out = buildAnnotatedString {
        append(line)
        var i = 0
        var seenNonSpace = false

        while (i < n) {
            when (state) {
                MultilineState.BlockComment -> {
                    val end = line.indexOf("*/", i)
                    if (end < 0) {
                        addStyle(StyleComment, i, n)
                        i = n
                    } else {
                        addStyle(StyleComment, i, end + 2)
                        i = end + 2
                        state = MultilineState.None
                    }
                    continue
                }
                MultilineState.TripleDoubleQuote -> {
                    val end = line.indexOf("\"\"\"", i)
                    if (end < 0) {
                        addStyle(StyleString, i, n)
                        i = n
                    } else {
                        addStyle(StyleString, i, end + 3)
                        i = end + 3
                        state = MultilineState.None
                    }
                    continue
                }
                MultilineState.TripleSingleQuote -> {
                    val end = line.indexOf("'''", i)
                    if (end < 0) {
                        addStyle(StyleString, i, n)
                        i = n
                    } else {
                        addStyle(StyleString, i, end + 3)
                        i = end + 3
                        state = MultilineState.None
                    }
                    continue
                }
                MultilineState.BacktickString -> {
                    var j = i
                    var closed = false
                    while (j < n) {
                        if (line[j] == '\\' && j + 1 < n) {
                            j += 2
                        } else if (line[j] == '`') {
                            j++
                            closed = true
                            break
                        } else {
                            j++
                        }
                    }
                    addStyle(StyleString, i, j)
                    i = j
                    if (closed) state = MultilineState.None
                    continue
                }
                else -> Unit
            }

            val c = line[i]
            if (c.isWhitespace()) {
                i++
                continue
            }

            if (!seenNonSpace && isConfig && c == '[' && line.trimEnd().endsWith(']')) {
                addStyle(StyleFunction, i, n)
                break
            }

            if (c == '/' && i + 1 < n && line[i + 1] == '/') {
                addStyle(StyleComment, i, n)
                break
            }
            if (c == '/' && i + 1 < n && line[i + 1] == '*') {
                val end = line.indexOf("*/", i + 2)
                if (end < 0) {
                    addStyle(StyleComment, i, n)
                    state = MultilineState.BlockComment
                    break
                } else {
                    addStyle(StyleComment, i, end + 2)
                    i = end + 2
                    continue
                }
            }
            if (useHashComment && c == '#' && (i == 0 || line[i - 1].isWhitespace())) {
                addStyle(StyleComment, i, n)
                break
            }
            if (useSqlComment && c == '-' && i + 1 < n && line[i + 1] == '-') {
                addStyle(StyleComment, i, n)
                break
            }

            if (line.startsWith("\"\"\"", i)) {
                val end = line.indexOf("\"\"\"", i + 3)
                if (end < 0) {
                    addStyle(StyleString, i, n)
                    state = MultilineState.TripleDoubleQuote
                    break
                } else {
                    addStyle(StyleString, i, end + 3)
                    i = end + 3
                    seenNonSpace = true
                    continue
                }
            }
            if (line.startsWith("'''", i)) {
                val end = line.indexOf("'''", i + 3)
                if (end < 0) {
                    addStyle(StyleString, i, n)
                    state = MultilineState.TripleSingleQuote
                    break
                } else {
                    addStyle(StyleString, i, end + 3)
                    i = end + 3
                    seenNonSpace = true
                    continue
                }
            }

            if (c == '"' || c == '\'' || c == '`') {
                if (c == '\'' && (ext == "rs" || ext == "rust") && i + 1 < n && isIdentStart(line[i + 1])) {
                    var j = i + 1
                    while (j < n && isIdentPart(line[j])) j++
                    if (j >= n || line[j] != '\'') {
                        addStyle(StyleType, i, j)
                        i = j
                        seenNonSpace = true
                        continue
                    }
                }
                var j = i + 1
                var closed = false
                while (j < n) {
                    if (line[j] == '\\' && j + 1 < n) {
                        j += 2
                    } else if (line[j] == c) {
                        j++
                        closed = true
                        break
                    } else {
                        j++
                    }
                }
                val isJsonKey = isConfig && c == '"' && skipSpaces(line, j).let { k -> k < n && line[k] == ':' }
                addStyle(if (isJsonKey) StyleTag else StyleString, i, j)
                if (!closed && c == '`') state = MultilineState.BacktickString
                i = j
                seenNonSpace = true
                continue
            }

            if (c == '@' || (c == '#' && i + 1 < n && line[i + 1] == '[')) {
                if (c == '#') {
                    val close = line.indexOf(']', i + 2)
                    val end = if (close >= 0) close + 1 else n
                    addStyle(StyleFunction, i, end)
                    i = end
                } else {
                    var j = i + 1
                    while (j < n && (isIdentPart(line[j]) || line[j] == '.')) j++
                    addStyle(StyleFunction, i, j)
                    i = j
                }
                seenNonSpace = true
                continue
            }

            if (c.isDigit() || (c == '.' && i + 1 < n && line[i + 1].isDigit())) {
                var j = i
                if (c == '0' && j + 1 < n && line[j + 1].lowercaseChar() in "xbo") {
                    j += 2
                    while (j < n && (line[j].isLetterOrDigit() || line[j] == '_')) j++
                } else {
                    while (j < n && (line[j].isDigit() || line[j] == '_' || line[j] == '.')) j++
                    if (j < n && line[j].lowercaseChar() == 'e') {
                        j++
                        if (j < n && (line[j] == '+' || line[j] == '-')) j++
                        while (j < n && (line[j].isDigit() || line[j] == '_')) j++
                    }
                    while (j < n && (line[j].isLetterOrDigit() || line[j] == '_')) j++
                }
                addStyle(StyleConstant, i, j)
                i = j
                seenNonSpace = true
                continue
            }

            if (isIdentStart(c)) {
                var j = i + 1
                while (j < n && (isIdentPart(line[j]) || (isConfig && line[j] == '-'))) j++
                val word = line.substring(i, j)
                val nextIdx = skipSpaces(line, j)
                val nextChar = if (nextIdx < n) line[nextIdx] else '\u0000'
                val prevChar = if (i > 0) line[i - 1] else '\u0000'

                if (!seenNonSpace && isConfig && (nextChar == ':' || nextChar == '=')) {
                    addStyle(StyleTag, i, j)
                    i = j
                    seenNonSpace = true
                    continue
                }

                if (j < n && line[j] == '!' && (ext == "rs" || ext == "rust")) {
                    addStyle(StyleFunction, i, j + 1)
                    i = j + 1
                    seenNonSpace = true
                    continue
                }

                val style = when {
                    word in Keywords -> StyleKeyword
                    word in Literals -> StyleConstant
                    word in BuiltinTypes -> StyleType
                    c.isUpperCase() && word.any { it.isLowerCase() } -> StyleType
                    word.length > 1 && word.all { it.isUpperCase() || it.isDigit() || it == '_' } -> StyleConstant
                    nextChar == '(' -> StyleFunction
                    prevChar == '.' -> StyleConstant
                    else -> null
                }
                if (style != null) addStyle(style, i, j)
                i = j
                seenNonSpace = true
                continue
            }

            if (c in "=+-*/%!&|^~<>?:") {
                var j = i + 1
                while (j < n && line[j] in "=+-*/%!&|^~<>?:") j++
                addStyle(StyleKeyword, i, j)
                i = j
                seenNonSpace = true
                continue
            }

            if (c in "{}[](),;.") {
                addStyle(StylePunctuation, i, i + 1)
            }
            seenNonSpace = true
            i++
        }
    }
    return out to state
}

private fun highlightMarkupLine(
    line: String,
    initialState: MultilineState
): Pair<AnnotatedString, MultilineState> {
    var state = initialState
    val n = line.length
    val out = buildAnnotatedString {
        append(line)
        var i = 0
        while (i < n) {
            if (state == MultilineState.HtmlComment) {
                val end = line.indexOf("-->", i)
                if (end < 0) {
                    addStyle(StyleComment, i, n)
                    i = n
                } else {
                    addStyle(StyleComment, i, end + 3)
                    i = end + 3
                    state = MultilineState.None
                }
                continue
            }
            if (line.startsWith("<!--", i)) {
                val end = line.indexOf("-->", i + 4)
                if (end < 0) {
                    addStyle(StyleComment, i, n)
                    state = MultilineState.HtmlComment
                    break
                } else {
                    addStyle(StyleComment, i, end + 3)
                    i = end + 3
                    continue
                }
            }
            val c = line[i]
            if (c == '<') {
                addStyle(StylePunctuation, i, i + 1)
                var j = i + 1
                if (j < n && (line[j] == '/' || line[j] == '!' || line[j] == '?')) {
                    addStyle(StylePunctuation, j, j + 1)
                    j++
                }
                val tagStart = j
                while (j < n && (isIdentPart(line[j]) || line[j] == '-' || line[j] == ':')) j++
                if (j > tagStart) {
                    val tagName = line.substring(tagStart, j)
                    addStyle(if (tagName[0].isUpperCase()) StyleType else StyleTag, tagStart, j)
                }
                while (j < n && line[j] != '>') {
                    val ch = line[j]
                    when {
                        ch.isWhitespace() -> j++
                        ch == '"' || ch == '\'' -> {
                            var k = j + 1
                            while (k < n && line[k] != ch) k++
                            if (k < n) k++
                            addStyle(StyleString, j, k)
                            j = k
                        }
                        isIdentStart(ch) -> {
                            var k = j + 1
                            while (k < n && (isIdentPart(line[k]) || line[k] == '-' || line[k] == ':')) k++
                            addStyle(StyleConstant, j, k)
                            j = k
                        }
                        else -> {
                            addStyle(StylePunctuation, j, j + 1)
                            j++
                        }
                    }
                }
                if (j < n && line[j] == '>') {
                    addStyle(StylePunctuation, j, j + 1)
                    j++
                }
                i = j
            } else {
                i++
            }
        }
    }
    return out to state
}

private fun isIdentStart(c: Char): Boolean = c.isLetter() || c == '_' || c == '$'
private fun isIdentPart(c: Char): Boolean = c.isLetterOrDigit() || c == '_' || c == '$'

private fun skipSpaces(s: String, start: Int): Int {
    var i = start
    while (i < s.length && s[i].isWhitespace()) i++
    return i
}
