package com.orch.app.terminal

import androidx.compose.runtime.Immutable
import com.orch.app.data.CoreBridge
import com.orch.app.data.runCatchingSuspend
import com.orch.app.data.toApiError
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
import kotlinx.coroutines.launch

enum class TerminalStatus { Disconnected, Connecting, Connected, Exited }

@Immutable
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

    private val lock = Any()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var renderJob: Job? = null
    private var connectJob: Job? = null
    private var renderPending = false
    private val emulator = VtTerminalEmulator(DEFAULT_COLS, DEFAULT_ROWS)
    private var activeId: String? = null
    private var connectionGen = 0L
    private var activeWorkspace = ""
    private var currentCols = DEFAULT_COLS
    private var currentRows = DEFAULT_ROWS
    private var revisionCounter = 0L

    fun connect(workspace: String, cols: Int = currentCols, rows: Int = currentRows) {
        val clampedCols = cols.coerceIn(VtTerminalEmulator.MIN_COLS, VtTerminalEmulator.MAX_COLS)
        val clampedRows = rows.coerceIn(VtTerminalEmulator.MIN_ROWS, VtTerminalEmulator.MAX_ROWS)
        val (gen, sessionId, prevId) = synchronized(lock) {
            if (activeId != null && activeWorkspace == workspace &&
                (_state.value.status == TerminalStatus.Connecting || _state.value.status == TerminalStatus.Connected)
            ) {
                return
            }
            val oldId = activeId
            connectJob?.cancel()
            if (activeWorkspace != workspace) emulator.clear()
            activeWorkspace = workspace
            currentCols = clampedCols
            currentRows = clampedRows
            emulator.resize(clampedCols, clampedRows)
            val nextGen = ++connectionGen
            val nextId = "mobile-$nextGen"
            activeId = nextId
            Triple(nextGen, nextId, oldId)
        }
        if (prevId != null) runCatching { core.terminalClose(prevId) }

        _state.update { it.copy(workspace = workspace, status = TerminalStatus.Connecting, error = null) }

        val job = scope.launch {
            val res = runCatchingSuspend {
                core.terminalOpen(
                    id = sessionId,
                    workspace = workspace,
                    cols = clampedCols,
                    rows = clampedRows,
                    onOpen = {
                        val stale = synchronized(lock) { connectionGen != gen }
                        if (stale) {
                            runCatching { core.terminalClose(sessionId) }
                        } else {
                            _state.update { it.copy(status = TerminalStatus.Connected, error = null) }
                        }
                    },
                    onData = { bytes ->
                        val active = synchronized(lock) {
                            if (connectionGen != gen) false else {
                                emulator.feedBytes(bytes)
                                renderPending = true
                                true
                            }
                        }
                        if (active) scheduleRender()
                    },
                    onExit = {
                        synchronized(lock) {
                            if (connectionGen != gen) return@terminalOpen
                            activeId = null
                        }
                        _state.update { it.copy(status = TerminalStatus.Exited) }
                    },
                    onError = { message ->
                        synchronized(lock) {
                            if (connectionGen != gen) return@terminalOpen
                        }
                        _state.update { it.copy(error = message) }
                    }
                )
            }
            res.onFailure { err ->
                synchronized(lock) {
                    if (connectionGen != gen) return@launch
                    activeId = null
                }
                _state.update {
                    it.copy(status = TerminalStatus.Disconnected, error = err.toApiError().message)
                }
            }
        }
        synchronized(lock) {
            if (connectionGen == gen) connectJob = job else job.cancel()
        }
    }

    fun sendInput(data: String) {
        if (data.isEmpty()) return
        val id = synchronized(lock) { activeId } ?: return
        runCatching { core.terminalWrite(id, data.toByteArray(Charsets.UTF_8)) }
    }

    fun resize(cols: Int, rows: Int) {
        val c = cols.coerceIn(VtTerminalEmulator.MIN_COLS, VtTerminalEmulator.MAX_COLS)
        val r = rows.coerceIn(VtTerminalEmulator.MIN_ROWS, VtTerminalEmulator.MAX_ROWS)
        val id = synchronized(lock) {
            if (c == currentCols && r == currentRows) return
            currentCols = c
            currentRows = r
            emulator.resize(c, r)
            renderPending = true
            activeId
        }
        scheduleRender()
        if (id != null) runCatching { core.terminalResize(id, c, r) }
    }

    fun clearOutput() {
        val snap = synchronized(lock) {
            renderJob?.cancel()
            renderJob = null
            renderPending = false
            emulator.clear()
            revisionCounter++
            emulator.snapshot()
        }
        publishSnapshot(snap)
    }

    fun disconnect() {
        val id = synchronized(lock) {
            connectionGen++
            connectJob?.cancel()
            connectJob = null
            val existing = activeId
            activeId = null
            existing
        } ?: return
        runCatching { core.terminalClose(id) }
        _state.update { it.copy(status = TerminalStatus.Disconnected) }
    }

    private fun scheduleRender() {
        synchronized(lock) {
            if (renderJob?.isActive == true) return
            renderJob = scope.launch {
                delay(RENDER_INTERVAL_MS)
                val snap = synchronized(lock) {
                    renderPending = false
                    revisionCounter++
                    emulator.snapshot()
                }
                publishSnapshot(snap)
                synchronized(lock) {
                    renderJob = null
                    if (renderPending) scheduleRender()
                }
            }
        }
    }

    private fun publishSnapshot(snap: TerminalSnapshot) {
        val rev = synchronized(lock) { revisionCounter }
        _state.update {
            it.copy(
                title = snap.title,
                rows = snap.rows,
                cursorRowIndex = snap.cursorRowIndex,
                cursorCol = snap.cursorCol,
                cursorVisible = snap.cursorVisible,
                isAltScreen = snap.isAltScreen,
                revision = rev
            )
        }
    }

    fun shutdown() {
        disconnect()
        scope.cancel()
    }

    private companion object {
        const val DEFAULT_COLS = 80
        const val DEFAULT_ROWS = 24
        const val RENDER_INTERVAL_MS = 32L
    }
}
