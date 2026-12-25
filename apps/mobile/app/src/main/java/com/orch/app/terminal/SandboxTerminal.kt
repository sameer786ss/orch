package com.orch.app.terminal

import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.orch.app.data.OrchClientBridge
import com.orch.app.data.clientConstants
import com.orch.app.data.normalizeWorkspaceUri
import com.orch.app.data.runCoreCatching
import com.orch.app.data.toUiMessage
import com.orch.app.ui.theme.TerminalBackground
import com.orch.app.ui.theme.TerminalForeground
import io.sentry.Sentry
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
import uniffi.orch_client.ClientTerminalHandle
import uniffi.orch_client.ClientTerminalServerFrame
import uniffi.orch_client.TerminalListener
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

class SandboxTerminal(private val core: OrchClientBridge) {
    private val _state = MutableStateFlow(TerminalUi())
    val state: StateFlow<TerminalUi> = _state.asStateFlow()

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lock = Any()
    private val emulatorLock = Any()

    private var activeId: String? = null
    private var activeHandle: ClientTerminalHandle? = null
    private var lastCols = 0
    private var lastRows = 0
    private var connectionGen = 0L
    private var closed = false

    fun connect(workspace: String, cols: Int, rows: Int) {
        val minCols = clientConstants.terminalMinCols
        val maxCols = clientConstants.terminalMaxCols
        val minRows = clientConstants.terminalMinRows
        val maxRows = clientConstants.terminalMaxRows
        val clampedCols = cols.coerceIn(minCols, maxCols)
        val clampedRows = rows.coerceIn(minRows, maxRows)
        val normWorkspace = normalizeWorkspaceUri(workspace)

        val prevHandle: ClientTerminalHandle?
        val prevEmulator: TerminalEmulator?
        val gen: Long
        val sessionId = UUID.randomUUID().toString()
        val modifiers = TerminalModifierController()

        lateinit var emulator: TerminalEmulator
        synchronized(lock) {
            if (closed) return
            val current = _state.value
            if (
                normalizeWorkspaceUri(current.workspace) == normWorkspace &&
                (current.status == TerminalStatus.Connecting || current.status == TerminalStatus.Connected)
            ) {
                return
            }
            connectionGen += 1
            gen = connectionGen
            prevHandle = activeHandle
            prevEmulator = current.emulator
            activeHandle = null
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
                val handle = synchronized(lock) {
                    if (!closed && activeId == sessionId) activeHandle else null
                } ?: return@create
                scope.launch { runCoreCatching { handle.writeBytes(bytes) } }
            },
            onResize = { dims ->
                val c = dims.columns.coerceIn(minCols, maxCols)
                val r = dims.rows.coerceIn(minRows, maxRows)
                val handle = synchronized(lock) {
                    if (!closed && activeId == sessionId && (c != lastCols || r != lastRows)) {
                        lastCols = c
                        lastRows = r
                        activeHandle
                    } else {
                        null
                    }
                } ?: return@create
                scope.launch { runCoreCatching { handle.resize(c.toUShort(), r.toUShort()) } }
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
        prevHandle?.disconnect()
        if (prevEmulator != null) {
            synchronized(emulatorLock) { runCatching { prevEmulator.close() } }
        }
        if (!published) {
            synchronized(emulatorLock) { runCatching { emulator.close() } }
            return
        }

        val listener = object : TerminalListener {
            override fun onFrame(frame: ClientTerminalServerFrame) {
                when (frame) {
                    is ClientTerminalServerFrame.Output -> {
                        if (frame.data.isNotEmpty()) {
                            synchronized(emulatorLock) {
                                val valid = synchronized(lock) { !closed && connectionGen == gen }
                                if (valid) {
                                    runCatching { emulator.writeInput(frame.data) }
                                }
                            }
                        }
                    }
                    is ClientTerminalServerFrame.Exited -> {
                        synchronized(lock) {
                            if (!closed && activeId == sessionId) {
                                activeId = null
                                activeHandle = null
                                _state.update { it.copy(status = TerminalStatus.Exited) }
                            }
                        }
                    }
                    is ClientTerminalServerFrame.Error -> {
                        synchronized(lock) {
                            if (!closed && activeId == sessionId) _state.update { it.copy(error = frame.message) }
                        }
                    }
                }
            }

            override fun onClosed() {
                synchronized(lock) {
                    if (!closed && activeId == sessionId && _state.value.status == TerminalStatus.Connected) {
                        activeId = null
                        activeHandle = null
                        _state.update { it.copy(status = TerminalStatus.Disconnected) }
                    }
                }
            }
        }

        scope.launch {
            val res = runCoreCatching {
                core.api.openTerminal(
                    workspaceUri = normWorkspace,
                    cols = clampedCols.toUShort(),
                    rows = clampedRows.toUShort(),
                    listener = listener,
                )
            }
            res.onSuccess { handle ->
                var resizeDims: Pair<Int, Int>? = null
                val accepted = synchronized(lock) {
                    if (closed || connectionGen != gen || activeId != sessionId) {
                        false
                    } else {
                        activeHandle = handle
                        if (lastCols != clampedCols || lastRows != clampedRows) {
                            resizeDims = lastCols to lastRows
                        }
                        _state.update { it.copy(status = TerminalStatus.Connected, error = null) }
                        true
                    }
                }
                if (!accepted) {
                    handle.disconnect()
                } else {
                    resizeDims?.let { (c, r) ->
                        runCoreCatching { handle.resize(c.toUShort(), r.toUShort()) }
                    }
                }
            }.onFailure { err ->
                val valid = synchronized(lock) {
                    if (closed || activeId != sessionId) {
                        false
                    } else {
                        activeId = null
                        activeHandle = null
                        _state.update {
                            it.copy(status = TerminalStatus.Disconnected, emulator = null, error = err.toUiMessage())
                        }
                        true
                    }
                }
                if (valid) {
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "terminal")
                        scope.setTag("orch.action", "connect")
                        scope.setExtra("workspace", workspace)
                    }
                    synchronized(emulatorLock) { runCatching { emulator.close() } }
                }
            }
        }
    }

    fun sendInput(data: String) {
        val handle = synchronized(lock) { if (closed) null else activeHandle } ?: return
        val transformed = _state.value.modifiers.applyAndClear(data)
        scope.launch {
            runCoreCatching { handle.writeBytes(transformed.toByteArray(Charsets.UTF_8)) }
        }
    }

    fun clearOutput() {
        _state.value.emulator?.clearScreen()
    }

    fun disconnect() {
        val prevHandle: ClientTerminalHandle?
        synchronized(lock) {
            connectionGen += 1
            activeId = null
            prevHandle = activeHandle
            activeHandle = null
        }
        prevHandle?.disconnect()
        _state.update {
            if (it.status == TerminalStatus.Disconnected || it.status == TerminalStatus.Exited) it
            else it.copy(status = TerminalStatus.Disconnected)
        }
    }

    fun shutdown() {
        val prevHandle: ClientTerminalHandle?
        val emulator: TerminalEmulator?
        synchronized(lock) {
            closed = true
            connectionGen += 1
            activeId = null
            prevHandle = activeHandle
            activeHandle = null
            emulator = _state.value.emulator
            _state.value = TerminalUi()
        }
        prevHandle?.disconnect()
        if (emulator != null) {
            synchronized(emulatorLock) { runCatching { emulator.close() } }
        }
        scope.cancel()
    }
}
