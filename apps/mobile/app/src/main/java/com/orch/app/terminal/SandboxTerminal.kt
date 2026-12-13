package com.orch.app.terminal

import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import com.orch.app.ui.theme.OrchObsidianDeep
import com.orch.app.ui.theme.OrchTextPrimary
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
    var shiftActive by mutableStateOf(false)
        private set

    fun toggleCtrl() {
        ctrlActive = !ctrlActive
    }

    fun toggleAlt() {
        altActive = !altActive
    }

    override fun isCtrlActive(): Boolean = ctrlActive
    override fun isAltActive(): Boolean = altActive
    override fun isShiftActive(): Boolean = shiftActive

    override fun clearTransients() {
        ctrlActive = false
        altActive = false
        shiftActive = false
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

    private var activeId: String? = null
    private var connectionGen = 0L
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
        val prevEmulator: TerminalEmulator?
        val gen: Long
        val sessionId = UUID.randomUUID().toString()
        val modifiers = TerminalModifierController()

        lateinit var emulator: TerminalEmulator
        emulator = TerminalEmulatorFactory.create(
            looper = Looper.getMainLooper(),
            initialRows = clampedRows,
            initialCols = clampedCols,
            defaultForeground = OrchTextPrimary,
            defaultBackground = OrchObsidianDeep,
            onKeyboardInput = { bytes ->
                synchronized(lock) {
                    if (!closed && activeId == sessionId) {
                        core.terminalSendBytes(sessionId, bytes)
                    }
                }
            },
            onResize = { dims ->
                synchronized(lock) {
                    if (!closed && activeId == sessionId) {
                        core.terminalResize(sessionId, dims.columns, dims.rows)
                    }
                }
            },
        )

        synchronized(lock) {
            if (closed) {
                runCatching { emulator.close() }
                return
            }
            prevId = activeId
            prevEmulator = _state.value.emulator
            activeId = sessionId
            connectionGen += 1
            gen = connectionGen
        }
        if (prevId != null) runCatching { core.terminalClose(prevId) }
        if (prevEmulator != null) runCatching { prevEmulator.close() }

        _state.value = TerminalUi(
            workspace = workspace,
            status = TerminalStatus.Connecting,
            emulator = emulator,
            modifiers = modifiers,
        )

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
                            val valid = synchronized(lock) { !closed && connectionGen == gen }
                            if (valid) {
                                runCatching { emulator.writeInput(bytes) }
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
                OrchSentry.captureError(
                    err,
                    area = "terminal",
                    action = "connect",
                    extras = mapOf("workspace" to workspace)
                )
                val valid = synchronized(lock) { !closed && connectionGen == gen }
                if (valid) {
                    synchronized(lock) {
                        if (activeId == sessionId) activeId = null
                    }
                    _state.update {
                        it.copy(status = TerminalStatus.Disconnected, error = err.toApiError().message)
                    }
                }
            }
        }
    }

    fun sendInput(data: String) {
        val id = synchronized(lock) { activeId } ?: return
        core.terminalSendBytes(id, data.toByteArray(Charsets.UTF_8))
    }

    fun resize(cols: Int, rows: Int) {
        val c = cols.coerceIn(MIN_COLS, MAX_COLS)
        val r = rows.coerceIn(MIN_ROWS, MAX_ROWS)
        val id = synchronized(lock) { activeId } ?: return
        _state.value.emulator?.resize(r, c)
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
        }
        if (prevId != null) runCatching { core.terminalClose(prevId) }
        if (emulator != null) runCatching { emulator.close() }
        scope.cancel()
    }

    private companion object {
        const val MIN_COLS = 20
        const val MAX_COLS = 240
        const val MIN_ROWS = 8
        const val MAX_ROWS = 100
    }
}
