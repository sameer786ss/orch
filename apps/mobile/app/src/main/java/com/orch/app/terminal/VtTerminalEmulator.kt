package com.orch.app.terminal

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicLong

@Immutable
data class TerminalRow(
    val id: Long,
    val content: AnnotatedString
)

@Immutable
data class TerminalSnapshot(
    val rows: List<TerminalRow>,
    val cursorRowIndex: Int,
    val cursorCol: Int,
    val cursorVisible: Boolean,
    val title: String,
    val isAltScreen: Boolean,
    val cols: Int,
    val viewportRows: Int
)

class VtTerminalEmulator(
    initialCols: Int = 80,
    initialRows: Int = 24,
    private val maxScrollback: Int = 2000
) {
    private var cols: Int = initialCols.coerceIn(MIN_COLS, MAX_COLS)
    private var rows: Int = initialRows.coerceIn(MIN_ROWS, MAX_ROWS)

    private val primaryScrollback = ArrayDeque<TerminalLine>()
    private var primaryScreen = Array(rows) { newLine(cols) }
    private var altScreen = Array(rows) { newLine(cols) }
    private var isAltScreen = false

    private var cursorRow = 0
    private var cursorCol = 0
    private var wrapPending = false
    private var cursorVisible = true
    private var scrollTop = 0
    private var scrollBottom = rows - 1

    private var savedPrimaryCursorRow = 0
    private var savedPrimaryCursorCol = 0
    private var savedPrimaryStyle = CellStyle.DEFAULT
    private var savedAltCursorRow = 0
    private var savedAltCursorCol = 0
    private var savedAltStyle = CellStyle.DEFAULT

    private var currentStyle = CellStyle.DEFAULT
    private var title: String = ""

    private var state = ParserState.Normal
    private val csiBuf = StringBuilder()
    private val oscBuf = StringBuilder()

    private val utf8Decoder = StandardCharsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPLACE)
        .onUnmappableCharacter(CodingErrorAction.REPLACE)
    private var pendingBytes = ByteArray(0)
    private var pendingHighSurrogate: Char = '\u0000'
    private val charOutBuf = CharBuffer.allocate(4096)

    private val screen: Array<TerminalLine>
        get() = if (isAltScreen) altScreen else primaryScreen

    fun feedBytes(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size) {
        if (length <= 0) return
        val input = if (pendingBytes.isEmpty()) {
            ByteBuffer.wrap(bytes, offset, length)
        } else {
            val combined = ByteArray(pendingBytes.size + length)
            System.arraycopy(pendingBytes, 0, combined, 0, pendingBytes.size)
            System.arraycopy(bytes, offset, combined, pendingBytes.size, length)
            pendingBytes = ByteArray(0)
            ByteBuffer.wrap(combined)
        }

        while (input.hasRemaining()) {
            charOutBuf.clear()
            val result = utf8Decoder.decode(input, charOutBuf, false)
            charOutBuf.flip()
            while (charOutBuf.hasRemaining()) {
                val ch = charOutBuf.get()
                if (pendingHighSurrogate != '\u0000') {
                    val high = pendingHighSurrogate
                    pendingHighSurrogate = '\u0000'
                    if (ch.isLowSurrogate()) {
                        processCodePoint(Character.toCodePoint(high, ch))
                        continue
                    }
                    processCodePoint(0xFFFD)
                }
                if (ch.isHighSurrogate()) {
                    pendingHighSurrogate = ch
                } else {
                    processCodePoint(ch.code)
                }
            }
            if (result.isUnderflow) {
                if (input.hasRemaining()) {
                    pendingBytes = ByteArray(input.remaining())
                    input.get(pendingBytes)
                }
                break
            }
        }
    }

    fun resize(newCols: Int, newRows: Int) {
        val c = newCols.coerceIn(MIN_COLS, MAX_COLS)
        val r = newRows.coerceIn(MIN_ROWS, MAX_ROWS)
        if (c == cols && r == rows) return

        primaryScreen = resizeGrid(primaryScreen, c, r, preserveScrollback = !isAltScreen)
        altScreen = resizeGrid(altScreen, c, r, preserveScrollback = false)
        cols = c
        rows = r
        scrollTop = 0
        scrollBottom = rows - 1
        cursorRow = cursorRow.coerceIn(0, rows - 1)
        cursorCol = cursorCol.coerceIn(0, cols - 1)
        wrapPending = false
    }

    fun clear() {
        primaryScrollback.clear()
        primaryScreen = Array(rows) { newLine(cols) }
        altScreen = Array(rows) { newLine(cols) }
        isAltScreen = false
        cursorRow = 0
        cursorCol = 0
        wrapPending = false
        scrollTop = 0
        scrollBottom = rows - 1
        currentStyle = CellStyle.DEFAULT
        state = ParserState.Normal
        csiBuf.clear()
        oscBuf.clear()
        pendingBytes = ByteArray(0)
        pendingHighSurrogate = '\u0000'
        utf8Decoder.reset()
    }

    fun snapshot(): TerminalSnapshot {
        val out = ArrayList<TerminalRow>(if (isAltScreen) rows else primaryScrollback.size + rows)
        if (!isAltScreen) {
            for (line in primaryScrollback) {
                out.add(line.toRow())
            }
        }
        val active = screen
        var lastNonBlankScreenRow = cursorRow
        if (!isAltScreen) {
            for (i in active.lastIndex downTo 0) {
                if (i <= cursorRow || !active[i].isBlank()) {
                    lastNonBlankScreenRow = i
                    break
                }
            }
        } else {
            lastNonBlankScreenRow = active.lastIndex
        }
        val baseIndex = out.size
        for (i in 0..lastNonBlankScreenRow) {
            out.add(active[i].toRow())
        }
        return TerminalSnapshot(
            rows = out,
            cursorRowIndex = (baseIndex + cursorRow).coerceIn(0, (out.size - 1).coerceAtLeast(0)),
            cursorCol = cursorCol.coerceIn(0, cols - 1),
            cursorVisible = cursorVisible,
            title = title,
            isAltScreen = isAltScreen,
            cols = cols,
            viewportRows = rows
        )
    }

    private fun resizeGrid(
        grid: Array<TerminalLine>,
        newCols: Int,
        newRows: Int,
        preserveScrollback: Boolean
    ): Array<TerminalLine> {
        val next = Array(newRows) { newLine(newCols) }
        val oldRows = grid.size
        if (preserveScrollback && newRows < oldRows) {
            val overflow = (cursorRow + 1 - newRows).coerceAtLeast(0)
            for (i in 0 until overflow.coerceAtMost(oldRows)) {
                pushScrollback(grid[i])
            }
            val start = overflow.coerceAtMost(oldRows)
            val copyCount = (oldRows - start).coerceAtMost(newRows)
            for (i in 0 until copyCount) {
                next[i] = grid[start + i].resized(newCols)
            }
            cursorRow = (cursorRow - start).coerceIn(0, newRows - 1)
        } else {
            val copyCount = minOf(oldRows, newRows)
            for (i in 0 until copyCount) {
                next[i] = grid[i].resized(newCols)
            }
        }
        return next
    }

    private fun processCodePoint(cp: Int) {
        if (cp > 0xFFFF) {
            when (state) {
                ParserState.Normal -> putCodePoint(cp)
                ParserState.Osc -> if (oscBuf.length < MAX_OSC_LEN) oscBuf.append(Character.toChars(cp))
                else -> Unit
            }
            return
        }
        val ch = cp.toChar()
        when (state) {
            ParserState.Normal -> handleNormal(ch)
            ParserState.Esc -> handleEsc(ch)
            ParserState.EscIntermediate -> {
                if (ch in '0'..'~') state = ParserState.Normal
            }
            ParserState.Csi -> handleCsiChar(ch)
            ParserState.Osc -> handleOscChar(ch)
            ParserState.OscEsc -> {
                if (ch == '\\') {
                    finishOsc()
                    state = ParserState.Normal
                } else {
                    oscBuf.append('\u001B').append(ch)
                    state = ParserState.Osc
                }
            }
            ParserState.Dcs -> {
                if (ch == '\u001B') state = ParserState.DcsEsc
                else if (ch == '\u0007') state = ParserState.Normal
            }
            ParserState.DcsEsc -> {
                state = if (ch == '\\') ParserState.Normal else ParserState.Dcs
            }
        }
    }

    private fun handleNormal(ch: Char) {
        when (ch) {
            '\u001B' -> state = ParserState.Esc
            '\u0007' -> Unit
            '\u0008' -> {
                wrapPending = false
                if (cursorCol > 0) cursorCol--
            }
            '\t' -> {
                wrapPending = false
                val nextStop = ((cursorCol / 8) + 1) * 8
                cursorCol = nextStop.coerceAtMost(cols - 1)
            }
            '\n', '\u000B', '\u000C' -> {
                wrapPending = false
                lineFeed()
            }
            '\r' -> {
                wrapPending = false
                cursorCol = 0
            }
            '\u000E', '\u000F' -> Unit
            else -> {
                if (ch >= ' ') putCodePoint(ch.code)
            }
        }
    }

    private fun handleEsc(ch: Char) {
        when (ch) {
            '[' -> {
                csiBuf.clear()
                state = ParserState.Csi
            }
            ']' -> {
                oscBuf.clear()
                state = ParserState.Osc
            }
            'P', '^', '_' -> state = ParserState.Dcs
            '(', ')', '*', '+', '#', ' ', '%' -> state = ParserState.EscIntermediate
            '7' -> {
                saveCursor()
                state = ParserState.Normal
            }
            '8' -> {
                restoreCursor()
                state = ParserState.Normal
            }
            'D' -> {
                wrapPending = false
                lineFeed()
                state = ParserState.Normal
            }
            'E' -> {
                wrapPending = false
                cursorCol = 0
                lineFeed()
                state = ParserState.Normal
            }
            'M' -> {
                wrapPending = false
                if (cursorRow == scrollTop) {
                    scrollDown(scrollTop, scrollBottom, 1)
                } else if (cursorRow > 0) {
                    cursorRow--
                }
                state = ParserState.Normal
            }
            'c' -> {
                clear()
                state = ParserState.Normal
            }
            else -> state = ParserState.Normal
        }
    }

    private fun handleCsiChar(ch: Char) {
        when {
            ch in '@'..'~' -> {
                executeCsi(ch, csiBuf.toString())
                csiBuf.clear()
                state = ParserState.Normal
            }
            ch == '\u001B' -> {
                csiBuf.clear()
                state = ParserState.Esc
            }
            csiBuf.length < MAX_CSI_LEN -> csiBuf.append(ch)
        }
    }

    private fun handleOscChar(ch: Char) {
        when (ch) {
            '\u0007' -> {
                finishOsc()
                state = ParserState.Normal
            }
            '\u001B' -> state = ParserState.OscEsc
            else -> if (oscBuf.length < MAX_OSC_LEN) oscBuf.append(ch)
        }
    }

    private fun finishOsc() {
        val raw = oscBuf.toString()
        oscBuf.clear()
        val sep = raw.indexOf(';')
        if (sep <= 0) return
        val code = raw.substring(0, sep).toIntOrNull() ?: return
        if (code == 0 || code == 2) {
            title = raw.substring(sep + 1).trim()
        }
    }

    private fun putCodePoint(cp: Int) {
        if (wrapPending) {
            wrapPending = false
            cursorCol = 0
            lineFeed()
        }
        val line = screen[cursorRow]
        line.setCell(cursorCol, cp, currentStyle)
        if (cursorCol >= cols - 1) {
            wrapPending = true
        } else {
            cursorCol++
        }
    }

    private fun lineFeed() {
        if (cursorRow == scrollBottom) {
            scrollUp(scrollTop, scrollBottom, 1)
        } else if (cursorRow < rows - 1) {
            cursorRow++
        }
    }

    private fun scrollUp(top: Int, bottom: Int, count: Int) {
        val n = count.coerceIn(1, bottom - top + 1)
        val active = screen
        if (!isAltScreen && top == 0 && bottom == rows - 1) {
            for (i in 0 until n) {
                pushScrollback(active[i])
            }
        }
        for (r in top..bottom - n) {
            active[r] = active[r + n]
        }
        for (r in bottom - n + 1..bottom) {
            active[r] = newLine(cols)
        }
    }

    private fun scrollDown(top: Int, bottom: Int, count: Int) {
        val n = count.coerceIn(1, bottom - top + 1)
        val active = screen
        for (r in bottom downTo top + n) {
            active[r] = active[r - n]
        }
        for (r in top until top + n) {
            active[r] = newLine(cols)
        }
    }

    private fun pushScrollback(line: TerminalLine) {
        primaryScrollback.addLast(line)
        while (primaryScrollback.size > maxScrollback) {
            primaryScrollback.removeFirst()
        }
    }

    private fun saveCursor() {
        if (isAltScreen) {
            savedAltCursorRow = cursorRow
            savedAltCursorCol = cursorCol
            savedAltStyle = currentStyle
        } else {
            savedPrimaryCursorRow = cursorRow
            savedPrimaryCursorCol = cursorCol
            savedPrimaryStyle = currentStyle
        }
    }

    private fun restoreCursor() {
        wrapPending = false
        if (isAltScreen) {
            cursorRow = savedAltCursorRow.coerceIn(0, rows - 1)
            cursorCol = savedAltCursorCol.coerceIn(0, cols - 1)
            currentStyle = savedAltStyle
        } else {
            cursorRow = savedPrimaryCursorRow.coerceIn(0, rows - 1)
            cursorCol = savedPrimaryCursorCol.coerceIn(0, cols - 1)
            currentStyle = savedPrimaryStyle
        }
    }

    private fun enterAltScreen(savePrimary: Boolean, clearAlt: Boolean) {
        if (savePrimary) saveCursor()
        if (!isAltScreen) {
            isAltScreen = true
            scrollTop = 0
            scrollBottom = rows - 1
            wrapPending = false
        }
        if (clearAlt) {
            altScreen = Array(rows) { newLine(cols) }
            cursorRow = 0
            cursorCol = 0
        }
    }

    private fun exitAltScreen(restorePrimary: Boolean) {
        if (isAltScreen) {
            isAltScreen = false
            scrollTop = 0
            scrollBottom = rows - 1
            wrapPending = false
        }
        if (restorePrimary) restoreCursor()
    }

    private fun executeCsi(cmd: Char, raw: String) {
        val isPrivate = raw.startsWith("?")
        val isGt = raw.startsWith(">")
        val cleaned = if (isPrivate || isGt) raw.substring(1) else raw
        val params = if (cleaned.isEmpty()) {
            emptyList()
        } else {
            cleaned.split(';').map { it.toIntOrNull() ?: 0 }
        }
        fun p(idx: Int, default: Int = 1): Int {
            val v = params.getOrNull(idx) ?: 0
            return if (v <= 0) default else v
        }

        if (isPrivate) {
            when (cmd) {
                'h' -> params.forEach { mode ->
                    when (mode) {
                        25 -> cursorVisible = true
                        47, 1047 -> enterAltScreen(savePrimary = false, clearAlt = mode == 1047)
                        1049 -> enterAltScreen(savePrimary = true, clearAlt = true)
                    }
                }
                'l' -> params.forEach { mode ->
                    when (mode) {
                        25 -> cursorVisible = false
                        47, 1047 -> exitAltScreen(restorePrimary = false)
                        1049 -> exitAltScreen(restorePrimary = true)
                    }
                }
            }
            return
        }

        when (cmd) {
            'A' -> {
                wrapPending = false
                val minRow = if (cursorRow >= scrollTop) scrollTop else 0
                cursorRow = (cursorRow - p(0)).coerceAtLeast(minRow)
            }
            'B', 'e' -> {
                wrapPending = false
                val maxRow = if (cursorRow <= scrollBottom) scrollBottom else rows - 1
                cursorRow = (cursorRow + p(0)).coerceAtMost(maxRow)
            }
            'C', 'a' -> {
                wrapPending = false
                cursorCol = (cursorCol + p(0)).coerceAtMost(cols - 1)
            }
            'D' -> {
                wrapPending = false
                cursorCol = (cursorCol - p(0)).coerceAtLeast(0)
            }
            'E' -> {
                wrapPending = false
                cursorRow = (cursorRow + p(0)).coerceAtMost(rows - 1)
                cursorCol = 0
            }
            'F' -> {
                wrapPending = false
                cursorRow = (cursorRow - p(0)).coerceAtLeast(0)
                cursorCol = 0
            }
            'G', '`' -> {
                wrapPending = false
                cursorCol = (p(0) - 1).coerceIn(0, cols - 1)
            }
            'd' -> {
                wrapPending = false
                cursorRow = (p(0) - 1).coerceIn(0, rows - 1)
            }
            'H', 'f' -> {
                wrapPending = false
                cursorRow = (p(0) - 1).coerceIn(0, rows - 1)
                cursorCol = (p(1) - 1).coerceIn(0, cols - 1)
            }
            'J' -> {
                wrapPending = false
                val active = screen
                when (params.firstOrNull() ?: 0) {
                    0 -> {
                        active[cursorRow].clearRange(cursorCol, cols, currentStyle)
                        for (r in cursorRow + 1 until rows) active[r].clearAll(currentStyle)
                    }
                    1 -> {
                        for (r in 0 until cursorRow) active[r].clearAll(currentStyle)
                        active[cursorRow].clearRange(0, cursorCol + 1, currentStyle)
                    }
                    2 -> {
                        for (r in 0 until rows) active[r].clearAll(currentStyle)
                    }
                    3 -> {
                        if (!isAltScreen) primaryScrollback.clear()
                        for (r in 0 until rows) active[r].clearAll(currentStyle)
                    }
                }
            }
            'K' -> {
                wrapPending = false
                val line = screen[cursorRow]
                when (params.firstOrNull() ?: 0) {
                    0 -> line.clearRange(cursorCol, cols, currentStyle)
                    1 -> line.clearRange(0, cursorCol + 1, currentStyle)
                    2 -> line.clearAll(currentStyle)
                }
            }
            'L' -> {
                wrapPending = false
                if (cursorRow in scrollTop..scrollBottom) {
                    scrollDown(cursorRow, scrollBottom, p(0))
                }
            }
            'M' -> {
                wrapPending = false
                if (cursorRow in scrollTop..scrollBottom) {
                    scrollUp(cursorRow, scrollBottom, p(0))
                }
            }
            'S' -> scrollUp(scrollTop, scrollBottom, p(0))
            'T' -> scrollDown(scrollTop, scrollBottom, p(0))
            '@' -> {
                wrapPending = false
                screen[cursorRow].insertChars(cursorCol, p(0), currentStyle)
            }
            'P' -> {
                wrapPending = false
                screen[cursorRow].deleteChars(cursorCol, p(0), currentStyle)
            }
            'X' -> {
                wrapPending = false
                screen[cursorRow].clearRange(cursorCol, cursorCol + p(0), currentStyle)
            }
            'r' -> {
                val top = (p(0, 1) - 1).coerceIn(0, rows - 1)
                val bottom = (p(1, rows) - 1).coerceIn(0, rows - 1)
                if (top < bottom) {
                    scrollTop = top
                    scrollBottom = bottom
                } else {
                    scrollTop = 0
                    scrollBottom = rows - 1
                }
                cursorRow = 0
                cursorCol = 0
                wrapPending = false
            }
            's' -> saveCursor()
            'u' -> restoreCursor()
            'm' -> applySgr(params)
        }
    }

    private fun applySgr(params: List<Int>) {
        if (params.isEmpty()) {
            currentStyle = CellStyle.DEFAULT
            return
        }
        var fg = currentStyle.fg
        var bg = currentStyle.bg
        var attrs = currentStyle.attrs
        var i = 0
        while (i < params.size) {
            when (val code = params[i]) {
                0 -> {
                    fg = COLOR_DEFAULT
                    bg = COLOR_DEFAULT
                    attrs = 0
                }
                1 -> attrs = attrs or ATTR_BOLD
                2 -> attrs = attrs or ATTR_DIM
                3 -> attrs = attrs or ATTR_ITALIC
                4 -> attrs = attrs or ATTR_UNDERLINE
                7 -> attrs = attrs or ATTR_INVERSE
                9 -> attrs = attrs or ATTR_STRIKE
                22 -> attrs = attrs and (ATTR_BOLD or ATTR_DIM).inv()
                23 -> attrs = attrs and ATTR_ITALIC.inv()
                24 -> attrs = attrs and ATTR_UNDERLINE.inv()
                27 -> attrs = attrs and ATTR_INVERSE.inv()
                29 -> attrs = attrs and ATTR_STRIKE.inv()
                in 30..37 -> fg = ANSI_16[code - 30]
                38 -> {
                    val mode = params.getOrNull(i + 1)
                    if (mode == 5 && i + 2 < params.size) {
                        fg = xterm256(params[i + 2])
                        i += 2
                    } else if (mode == 2 && i + 4 < params.size) {
                        fg = packRgb(params[i + 2], params[i + 3], params[i + 4])
                        i += 4
                    }
                }
                39 -> fg = COLOR_DEFAULT
                in 40..47 -> bg = ANSI_16[code - 40]
                48 -> {
                    val mode = params.getOrNull(i + 1)
                    if (mode == 5 && i + 2 < params.size) {
                        bg = xterm256(params[i + 2])
                        i += 2
                    } else if (mode == 2 && i + 4 < params.size) {
                        bg = packRgb(params[i + 2], params[i + 3], params[i + 4])
                        i += 4
                    }
                }
                49 -> bg = COLOR_DEFAULT
                in 90..97 -> fg = ANSI_16[8 + (code - 90)]
                in 100..107 -> bg = ANSI_16[8 + (code - 100)]
            }
            i++
        }
        currentStyle = CellStyle(fg = fg, bg = bg, attrs = attrs)
    }

    private fun newLine(width: Int): TerminalLine = TerminalLine(NEXT_LINE_ID.getAndIncrement(), width)

    private enum class ParserState { Normal, Esc, EscIntermediate, Csi, Osc, OscEsc, Dcs, DcsEsc }

    private data class CellStyle(val fg: Int, val bg: Int, val attrs: Int) {
        companion object {
            val DEFAULT = CellStyle(COLOR_DEFAULT, COLOR_DEFAULT, 0)
        }
    }

    private class TerminalLine(val id: Long, width: Int) {
        private var cells = IntArray(width) { ' '.code }
        private var fgs = IntArray(width) { COLOR_DEFAULT }
        private var bgs = IntArray(width) { COLOR_DEFAULT }
        private var attrs = IntArray(width) { 0 }
        private var dirty = true
        private var cachedRow = TerminalRow(id, AnnotatedString(""))

        fun setCell(col: Int, cp: Int, style: CellStyle) {
            if (col !in cells.indices) return
            cells[col] = cp
            fgs[col] = style.fg
            bgs[col] = style.bg
            attrs[col] = style.attrs
            dirty = true
        }

        fun clearRange(start: Int, endExclusive: Int, style: CellStyle) {
            val from = start.coerceIn(0, cells.size)
            val to = endExclusive.coerceIn(from, cells.size)
            for (i in from until to) {
                cells[i] = ' '.code
                fgs[i] = COLOR_DEFAULT
                bgs[i] = style.bg
                attrs[i] = 0
            }
            dirty = true
        }

        fun clearAll(style: CellStyle) {
            clearRange(0, cells.size, style)
        }

        fun insertChars(col: Int, count: Int, style: CellStyle) {
            if (col !in cells.indices) return
            val n = count.coerceIn(1, cells.size - col)
            for (i in cells.lastIndex downTo col + n) {
                cells[i] = cells[i - n]
                fgs[i] = fgs[i - n]
                bgs[i] = bgs[i - n]
                attrs[i] = attrs[i - n]
            }
            clearRange(col, col + n, style)
        }

        fun deleteChars(col: Int, count: Int, style: CellStyle) {
            if (col !in cells.indices) return
            val n = count.coerceIn(1, cells.size - col)
            for (i in col until cells.size - n) {
                cells[i] = cells[i + n]
                fgs[i] = fgs[i + n]
                bgs[i] = bgs[i + n]
                attrs[i] = attrs[i + n]
            }
            clearRange(cells.size - n, cells.size, style)
        }

        fun resized(newWidth: Int): TerminalLine {
            if (newWidth == cells.size) return this
            val next = TerminalLine(id, newWidth)
            val copy = minOf(cells.size, newWidth)
            System.arraycopy(cells, 0, next.cells, 0, copy)
            System.arraycopy(fgs, 0, next.fgs, 0, copy)
            System.arraycopy(bgs, 0, next.bgs, 0, copy)
            System.arraycopy(attrs, 0, next.attrs, 0, copy)
            next.dirty = true
            return next
        }

        fun isBlank(): Boolean {
            for (i in cells.indices) {
                if (cells[i] != ' '.code || bgs[i] != COLOR_DEFAULT) return false
            }
            return true
        }

        fun toRow(): TerminalRow {
            if (!dirty) return cachedRow
            var end = cells.size
            while (end > 0 && cells[end - 1] == ' '.code && bgs[end - 1] == COLOR_DEFAULT && (attrs[end - 1] and ATTR_INVERSE) == 0) {
                end--
            }
            val annotated = if (end == 0) {
                AnnotatedString("")
            } else {
                buildAnnotatedString {
                    var cellIdx = 0
                    while (cellIdx < end) {
                        val fg = fgs[cellIdx]
                        val bg = bgs[cellIdx]
                        val attr = attrs[cellIdx]
                        val strStart = length
                        while (cellIdx < end && fgs[cellIdx] == fg && bgs[cellIdx] == bg && attrs[cellIdx] == attr) {
                            val cp = cells[cellIdx]
                            if (cp <= 0xFFFF) append(cp.toChar()) else append(String(Character.toChars(cp)))
                            cellIdx++
                        }
                        if (fg != COLOR_DEFAULT || bg != COLOR_DEFAULT || attr != 0) {
                            addStyle(spanStyleFor(fg, bg, attr), strStart, length)
                        }
                    }
                }
            }
            cachedRow = TerminalRow(id, annotated)
            dirty = false
            return cachedRow
        }
    }

    companion object {
        const val MIN_COLS = 10
        const val MAX_COLS = 500
        const val MIN_ROWS = 4
        const val MAX_ROWS = 200

        private const val MAX_CSI_LEN = 128
        private const val MAX_OSC_LEN = 512
        private const val COLOR_DEFAULT = -1

        private const val ATTR_BOLD = 1 shl 0
        private const val ATTR_DIM = 1 shl 1
        private const val ATTR_ITALIC = 1 shl 2
        private const val ATTR_UNDERLINE = 1 shl 3
        private const val ATTR_INVERSE = 1 shl 4
        private const val ATTR_STRIKE = 1 shl 5

        private val NEXT_LINE_ID = AtomicLong(1L)

        private val ANSI_16 = intArrayOf(
            0xFF1E1E1E.toInt(), 0xFFE06C75.toInt(), 0xFF98C379.toInt(), 0xFFE5C07B.toInt(),
            0xFF61AFEF.toInt(), 0xFFC678DD.toInt(), 0xFF56B6C2.toInt(), 0xFFABB2BF.toInt(),
            0xFF5C6370.toInt(), 0xFFFF7B86.toInt(), 0xFFB5E890.toInt(), 0xFFFFD68A.toInt(),
            0xFF79C0FF.toInt(), 0xFFD995F0.toInt(), 0xFF6CD6E3.toInt(), 0xFFFFFFFF.toInt()
        )

        private fun packRgb(r: Int, g: Int, b: Int): Int {
            val cr = r.coerceIn(0, 255)
            val cg = g.coerceIn(0, 255)
            val cb = b.coerceIn(0, 255)
            return (0xFF shl 24) or (cr shl 16) or (cg shl 8) or cb
        }

        private fun xterm256(index: Int): Int {
            val idx = index.coerceIn(0, 255)
            if (idx < 16) return ANSI_16[idx]
            if (idx < 232) {
                val c = idx - 16
                val r = (c / 36) % 6
                val g = (c / 6) % 6
                val b = c % 6
                fun comp(v: Int) = if (v == 0) 0 else 55 + v * 40
                return packRgb(comp(r), comp(g), comp(b))
            }
            val gray = 8 + (idx - 232) * 10
            return packRgb(gray, gray, gray)
        }

        private fun spanStyleFor(fg: Int, bg: Int, attr: Int): SpanStyle {
            val inverse = (attr and ATTR_INVERSE) != 0
            val rawFg = if (inverse) bg else fg
            val rawBg = if (inverse) fg else bg
            val fgColor = when {
                rawFg != COLOR_DEFAULT -> Color(rawFg)
                inverse -> Color(0xFF0A0A0A)
                else -> Color.Unspecified
            }.let { color ->
                if (color != Color.Unspecified && (attr and ATTR_DIM) != 0) color.copy(alpha = 0.6f) else color
            }
            val bgColor = when {
                rawBg != COLOR_DEFAULT -> Color(rawBg)
                inverse -> Color(0xFFE5E5E5)
                else -> Color.Unspecified
            }
            val decoration = when {
                (attr and ATTR_UNDERLINE) != 0 && (attr and ATTR_STRIKE) != 0 ->
                    TextDecoration.combine(listOf(TextDecoration.Underline, TextDecoration.LineThrough))
                (attr and ATTR_UNDERLINE) != 0 -> TextDecoration.Underline
                (attr and ATTR_STRIKE) != 0 -> TextDecoration.LineThrough
                else -> null
            }
            return SpanStyle(
                color = fgColor,
                background = bgColor,
                fontWeight = if ((attr and ATTR_BOLD) != 0) FontWeight.Bold else null,
                fontStyle = if ((attr and ATTR_ITALIC) != 0) FontStyle.Italic else null,
                textDecoration = decoration
            )
        }
    }
}
