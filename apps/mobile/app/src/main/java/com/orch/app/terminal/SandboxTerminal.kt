package com.orch.app.terminal

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import com.orch.app.data.CoreBridge
import com.orch.app.data.runCatchingSuspend
import com.orch.app.data.toApiError
import com.orch.app.ui.theme.OrchObsidianDeep
import com.orch.app.ui.theme.OrchTextPrimary
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import uniffi.orch_client_core.VtSnapshot
import uniffi.orch_client_core.VtTerminal
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

enum class TerminalStatus { Disconnected, Connecting, Connected, Exited }

@Immutable
data class TerminalRow(
    val id: Long,
    val content: AnnotatedString
)

data class TerminalUi(
    val workspace: String = "",
    val status: TerminalStatus = TerminalStatus.Disconnected,
    val title: String = "",
    val rows: List<TerminalRow> = emptyList(),
    val cursorRowIndex: Int = 0,
    val cursorCol: Int = 0,
    val cursorVisible: Boolean = true,
    val isAltScreen: Boolean = false,
    val revision: Long = 0L,
    val error: String? = null
)

class SandboxTerminal(private val core: CoreBridge) {
    private val _state = MutableStateFlow(TerminalUi())
    val state: StateFlow<TerminalUi> = _state.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val dirty = AtomicBoolean(false)
    private val lock = Any()

    private var vt = VtTerminal(DEFAULT_COLS.toUShort(), DEFAULT_ROWS.toUShort(), DEFAULT_SCROLLBACK.toUInt())
    private var renderJob: Job? = null
    private var activeId: String? = null
    private var connectionGen = 0L
    private var revisionCounter = 0L
    private var closed = false

    fun connect(workspace: String, cols: Int, rows: Int) {
        val clampedCols = cols.coerceIn(MIN_COLS, MAX_COLS)
        val clampedRows = rows.coerceIn(MIN_ROWS, MAX_ROWS)

        synchronized(lock) {
            if (closed) return
            val current = _state.value
            if (
                current.workspace == workspace &&
                (current.status == TerminalStatus.Connecting || current.status == TerminalStatus.Connected)
            ) {
                return
            }
        }

        val prevId: String?
        val oldVt: VtTerminal
        val gen: Long
        val sessionId = UUID.randomUUID().toString()
        synchronized(lock) {
            if (closed) return
            prevId = activeId
            activeId = sessionId
            connectionGen += 1
            gen = connectionGen
            oldVt = vt
            vt = VtTerminal(clampedCols.toUShort(), clampedRows.toUShort(), DEFAULT_SCROLLBACK.toUInt())
            dirty.set(false)
        }
        runCatching { oldVt.close() }
        if (prevId != null) runCatching { core.terminalClose(prevId) }

        _state.update {
            TerminalUi(
                workspace = workspace,
                status = TerminalStatus.Connecting
            )
        }

        scope.launch {
            val res = runCatchingSuspend {
                core.terminalOpen(
                    id = sessionId,
                    workspace = workspace,
                    cols = clampedCols,
                    rows = clampedRows,
                    onOpen = {
                        val valid = synchronized(lock) { !closed && connectionGen == gen && activeId == sessionId }
                        if (!valid) {
                            runCatching { core.terminalClose(sessionId) }
                        } else {
                            _state.update { it.copy(status = TerminalStatus.Connected, error = null) }
                            startRenderLoop()
                        }
                    },
                    onData = { bytes ->
                        if (bytes.isNotEmpty()) {
                            val fed = synchronized(lock) {
                                if (closed || connectionGen != gen) {
                                    false
                                } else {
                                    vt.feed(bytes)
                                    revisionCounter += 1
                                    true
                                }
                            }
                            if (fed) dirty.set(true)
                        }
                    },
                    onExit = {
                        val snap = synchronized(lock) {
                            if (closed || connectionGen != gen) return@synchronized null
                            if (activeId == sessionId) activeId = null
                            vt.snapshot()
                        } ?: return@terminalOpen
                        stopRenderLoop()
                        publishSnapshot(snap)
                        _state.update { it.copy(status = TerminalStatus.Exited) }
                    },
                    onError = { message ->
                        val isCurrent = synchronized(lock) {
                            if (closed || connectionGen != gen) return@synchronized false
                            if (activeId == sessionId) activeId = null
                            true
                        }
                        if (!isCurrent) return@terminalOpen
                        stopRenderLoop()
                        _state.update { it.copy(status = TerminalStatus.Disconnected, error = message) }
                    }
                )
            }
            res.onFailure { err ->
                val isCurrent = synchronized(lock) {
                    if (closed || connectionGen != gen) return@synchronized false
                    if (activeId == sessionId) activeId = null
                    true
                }
                if (!isCurrent) return@onFailure
                stopRenderLoop()
                _state.update {
                    it.copy(status = TerminalStatus.Disconnected, error = err.toApiError().message)
                }
            }
        }
    }

    fun sendInput(data: String) {
        if (data.isEmpty()) return
        val id = synchronized(lock) { if (closed) null else activeId } ?: return
        runCatching { core.terminalWrite(id, data.toByteArray(Charsets.UTF_8)) }
    }

    fun resize(cols: Int, rows: Int) {
        val c = cols.coerceIn(MIN_COLS, MAX_COLS)
        val r = rows.coerceIn(MIN_ROWS, MAX_ROWS)
        val id = synchronized(lock) {
            if (closed) return
            vt.resize(c.toUShort(), r.toUShort())
            revisionCounter += 1
            dirty.set(true)
            activeId
        }
        if (id != null) runCatching { core.terminalResize(id, c, r) }
    }

    fun clearOutput() {
        val snap = synchronized(lock) {
            if (closed) return
            vt.clear()
            revisionCounter += 1
            dirty.set(false)
            vt.snapshot()
        }
        publishSnapshot(snap)
    }

    fun disconnect() {
        val id = synchronized(lock) {
            connectionGen += 1
            val prev = activeId
            activeId = null
            prev
        }
        stopRenderLoop()
        if (id != null) runCatching { core.terminalClose(id) }
        _state.update { it.copy(status = TerminalStatus.Disconnected) }
    }

    private fun startRenderLoop() {
        synchronized(lock) {
            if (closed) return
            renderJob?.cancel()
            renderJob = scope.launch {
                while (isActive) {
                    delay(RENDER_INTERVAL_MS)
                    if (dirty.compareAndSet(true, false)) {
                        val snap = synchronized(lock) { if (closed) null else vt.snapshot() } ?: break
                        publishSnapshot(snap)
                    }
                }
            }
        }
    }

    private fun stopRenderLoop() {
        synchronized(lock) {
            renderJob?.cancel()
            renderJob = null
        }
    }

    private fun publishSnapshot(snap: VtSnapshot) {
        val rev = synchronized(lock) { revisionCounter }
        val rows = snap.rows.mapIndexed { idx, row ->
            val content = buildAnnotatedString {
                for (span in row.spans) {
                    val rawFg = if (span.fg == 0u) DEFAULT_FG else Color(span.fg.toInt())
                    val rawBg = if (span.bg == 0u) Color.Unspecified else Color(span.bg.toInt())
                    val fg = if (span.inverse) {
                        if (rawBg == Color.Unspecified) DEFAULT_BG else rawBg
                    } else {
                        rawFg
                    }
                    val bg = if (span.inverse) rawFg else rawBg
                    val style = SpanStyle(
                        color = fg,
                        background = bg,
                        fontWeight = if (span.bold) FontWeight.Bold else null,
                        fontStyle = if (span.italic) FontStyle.Italic else null,
                        textDecoration = if (span.underline) TextDecoration.Underline else null
                    )
                    pushStyle(style)
                    append(span.text)
                    pop()
                }
            }
            TerminalRow(id = idx.toLong(), content = content)
        }

        _state.update {
            it.copy(
                title = snap.title,
                rows = rows,
                cursorRowIndex = snap.cursorRow.toInt(),
                cursorCol = snap.cursorCol.toInt(),
                cursorVisible = snap.cursorVisible,
                isAltScreen = snap.isAltScreen,
                revision = rev
            )
        }
    }

    fun shutdown() {
        val (id, toClose) = synchronized(lock) {
            closed = true
            connectionGen += 1
            val prev = activeId
            activeId = null
            renderJob?.cancel()
            renderJob = null
            prev to vt
        }
        if (id != null) runCatching { core.terminalClose(id) }
        runCatching { toClose.close() }
        scope.cancel()
    }

    private companion object {
        const val MIN_COLS = 20
        const val MAX_COLS = 240
        const val MIN_ROWS = 8
        const val MAX_ROWS = 120
        const val DEFAULT_COLS = 80
        const val DEFAULT_ROWS = 24
        const val DEFAULT_SCROLLBACK = 4000
        const val RENDER_INTERVAL_MS = 32L
        val DEFAULT_FG = OrchTextPrimary
        val DEFAULT_BG = OrchObsidianDeep
    }
}
