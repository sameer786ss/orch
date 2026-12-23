package com.orch.app.terminal

import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchSentry
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import com.orch.app.ui.theme.TerminalBackground
import com.orch.app.ui.theme.TerminalForeground
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.connectbot.terminal.ModifierManager
import org.connectbot.terminal.TerminalEmulator
import org.connectbot.terminal.TerminalEmulatorFactory
import java.util.UUID

enum class TerminalStatus { Disconnected, Connecting, Connected, Exited }

class TerminalModifierController : ModifierManager {
    var ctrlActive by mutableStateOf(false)
        private set
    var altActive by mutableStateOf(false)
        private set

    fun toggleCtrl() {
        ctrlActive = !ctrlActive
    }

    fun toggleAlt() {
        altActive = !altActive
    }

    override fun isCtrlActive(): Boolean = ctrlActive
    override fun isAltActive(): Boolean = altActive
    override fun isShiftActive(): Boolean = false

    fun applyAndClear(sequence: String): String {
        val useCtrl = ctrlActive
        val useAlt = altActive
        clearTransients()
        var out = sequence
        if (useCtrl && out.length == 1) {
            val ch = out[0].uppercaseChar()
            if (ch in '@'..'_' || ch == ' ') {
                out = (ch.code and 0x1F).toChar().toString()
            }
        }
        if (useAlt && out.isNotEmpty() && !out.startsWith('\u001b')) {
            out = "\u001b$out"
        }
        return out
    }

    override fun clearTransients() {
        ctrlActive = false
        altActive = false
    }
}

data class TerminalUi(
    val workspace: String = "",
    val status: TerminalStatus = TerminalStatus.Disconnected,
    val emulator: TerminalEmulator? = null,
    val modifiers: TerminalModifierController = TerminalModifierController(),
    val error: String? = null
)

class SandboxTerminal(private val core: CoreBridge) {
    private val _state = MutableStateFlow(TerminalUi())
    val state: StateFlow<TerminalUi> = _state.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private val emulatorLock = Any()

    private var activeId: String? = null
    private var lastCols = 0
    private var lastRows = 0
    private var connectionGen = 0L
    private var closed = false

    fun connect(workspace: String, cols: Int, rows: Int) {
        val clampedCols = cols.coerceIn(MIN_COLS, MAX_COLS)
        val clampedRows = rows.coerceIn(MIN_ROWS, MAX_ROWS)
        val normWorkspace = normalizeWorkspacePath(workspace)

        val prevId: String?
        val prevEmulator: TerminalEmulator?
        val gen: Long
        val sessionId = UUID.randomUUID().toString()
        val modifiers = TerminalModifierController()

        lateinit var emulator: TerminalEmulator
        synchronized(lock) {
            if (closed) return
            val current = _state.value
            if (
                normalizeWorkspacePath(current.workspace) == normWorkspace &&
                (current.status == TerminalStatus.Connecting || current.status == TerminalStatus.Connected)
            ) {
                return
            }
            connectionGen += 1
            gen = connectionGen
            prevId = activeId
            prevEmulator = current.emulator
            activeId = sessionId
            lastCols = clampedCols
            lastRows = clampedRows
        }

        emulator = TerminalEmulatorFactory.create(
            looper = Looper.getMainLooper(),
            initialRows = clampedRows,
            initialCols = clampedCols,
            defaultForeground = TerminalForeground,
            defaultBackground = TerminalBackground,
            onKeyboardInput = { bytes ->
                val targetId = synchronized(lock) {
                    if (!closed && activeId == sessionId) sessionId else null
                } ?: return@create
                core.terminalSendBytes(targetId, bytes)
            },
            onResize = { dims ->
                val c = dims.columns.coerceIn(MIN_COLS, MAX_COLS)
                val r = dims.rows.coerceIn(MIN_ROWS, MAX_ROWS)
                val targetId = synchronized(lock) {
                    if (closed || activeId != sessionId || (c == lastCols && r == lastRows)) {
                        null
                    } else {
                        lastCols = c
                        lastRows = r
                        sessionId
                    }
                } ?: return@create
                core.terminalResize(targetId, c, r)
            },
        )

        val published = synchronized(lock) {
            if (closed || connectionGen != gen || activeId != sessionId) {
                false
            } else {
                _state.value = TerminalUi(
                    workspace = workspace,
                    status = TerminalStatus.Connecting,
                    emulator = emulator,
                    modifiers = modifiers,
                )
                true
            }
        }
        if (prevId != null) runCatching { core.terminalClose(prevId) }
        if (prevEmulator != null) {
            synchronized(emulatorLock) { runCatching { prevEmulator.close() } }
        }
        if (!published) {
            synchronized(emulatorLock) { runCatching { emulator.close() } }
            return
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
                        }
                    },
                    onData = { bytes ->
                        if (bytes.isNotEmpty()) {
                            synchronized(emulatorLock) {
                                val valid = synchronized(lock) { !closed && connectionGen == gen }
                                if (valid) {
                                    runCatching { emulator.writeInput(bytes) }
                                }
                            }
                        }
                    },
                    onExit = {
                        val valid = synchronized(lock) {
                            if (closed || connectionGen != gen) {
                                false
                            } else {
                                if (activeId == sessionId) activeId = null
                                true
                            }
                        }
                        if (valid) {
                            _state.update { it.copy(status = TerminalStatus.Exited) }
                        }
                    },
                    onError = { message ->
                        val valid = synchronized(lock) { !closed && connectionGen == gen }
                        if (valid) {
                            _state.update { it.copy(error = message) }
                        }
                    },
                )
            }
            res.onFailure { err ->
                val valid = synchronized(lock) {
                    if (closed || connectionGen != gen) {
                        false
                    } else {
                        if (activeId == sessionId) activeId = null
                        true
                    }
                }
                if (valid) {
                    OrchSentry.captureError(
                        err,
                        area = "terminal",
                        action = "connect",
                        extras = mapOf("workspace" to workspace)
                    )
                    runCatching { emulator.close() }
                    _state.update {
                        it.copy(
                            status = TerminalStatus.Disconnected,
                            emulator = null,
                            error = err.toApiError().message
                        )
                    }
                }
            }
        }
    }

    fun sendInput(data: String) {
        val id = synchronized(lock) { if (closed) null else activeId } ?: return
        val transformed = _state.value.modifiers.applyAndClear(data)
        core.terminalSendBytes(id, transformed.toByteArray(Charsets.UTF_8))
    }

    fun resize(cols: Int, rows: Int) {
        val c = cols.coerceIn(MIN_COLS, MAX_COLS)
        val r = rows.coerceIn(MIN_ROWS, MAX_ROWS)
        val (id, emulator) = synchronized(lock) {
            val currentId = activeId
            if (closed || currentId == null || (c == lastCols && r == lastRows)) {
                return
            }
            lastCols = c
            lastRows = r
            currentId to _state.value.emulator
        }
        emulator?.resize(r, c)
        core.terminalResize(id, c, r)
    }

    fun clearOutput() {
        _state.value.emulator?.clearScreen()
    }

    fun disconnect() {
        val prevId: String?
        synchronized(lock) {
            connectionGen += 1
            prevId = activeId
            activeId = null
        }
        if (prevId != null) runCatching { core.terminalClose(prevId) }
        _state.update {
            if (it.status == TerminalStatus.Disconnected || it.status == TerminalStatus.Exited) it
            else it.copy(status = TerminalStatus.Disconnected)
        }
    }

    fun shutdown() {
        val prevId: String?
        val emulator: TerminalEmulator?
        synchronized(lock) {
            closed = true
            connectionGen += 1
            prevId = activeId
            activeId = null
            emulator = _state.value.emulator
            _state.value = TerminalUi()
        }
        if (prevId != null) runCatching { core.terminalClose(prevId) }
        if (emulator != null) {
            synchronized(emulatorLock) { runCatching { emulator.close() } }
        }
        scope.cancel()
    }

    internal companion object {
        const val MIN_COLS = OrchConstants.TERMINAL_MIN_COLS
        const val MAX_COLS = OrchConstants.TERMINAL_MAX_COLS
        const val MIN_ROWS = OrchConstants.TERMINAL_MIN_ROWS
        const val MAX_ROWS = OrchConstants.TERMINAL_MAX_ROWS
    }
}
