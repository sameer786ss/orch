package com.orch.app.terminal

import androidx.compose.runtime.Immutable
import com.orch.app.data.OrchClient
import com.orch.app.data.OrchJson
import com.orch.app.data.parseErrorBody
import com.orch.app.data.toApiError
import io.sentry.Sentry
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
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.encodeUtf8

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

class SandboxTerminal(private val client: OrchClient) {
    private val _state = MutableStateFlow(TerminalUi())
    val state: StateFlow<TerminalUi> = _state.asStateFlow()

    private val lock = Any()
    private val renderScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private var renderJob: Job? = null
    private var renderPending = false
    private val emulator = VtTerminalEmulator(DEFAULT_COLS, DEFAULT_ROWS)
    private var socket: WebSocket? = null
    private var connectionGen = 0L
    private var activeWorkspace = ""
    private var currentCols = DEFAULT_COLS
    private var currentRows = DEFAULT_ROWS
    private var revisionCounter = 0L

    fun connect(workspace: String, cols: Int = currentCols, rows: Int = currentRows) {
        val clampedCols = cols.coerceIn(VtTerminalEmulator.MIN_COLS, VtTerminalEmulator.MAX_COLS)
        val clampedRows = rows.coerceIn(VtTerminalEmulator.MIN_ROWS, VtTerminalEmulator.MAX_ROWS)
        val gen: Long = synchronized(lock) {
            if (socket != null && activeWorkspace == workspace &&
                (_state.value.status == TerminalStatus.Connecting || _state.value.status == TerminalStatus.Connected)
            ) {
                return
            }
            socket?.close(1000, "reconnect")
            socket = null
            if (activeWorkspace != workspace) {
                emulator.clear()
            }
            activeWorkspace = workspace
            currentCols = clampedCols
            currentRows = clampedRows
            emulator.resize(clampedCols, clampedRows)
            ++connectionGen
        }

        _state.update {
            it.copy(
                workspace = workspace,
                status = TerminalStatus.Connecting,
                error = null
            )
        }

        val url = client.baseUrl.newBuilder()
            .addPathSegments("cloud/terminal")
            .addQueryParameter("workspace", workspace)
            .addQueryParameter("cols", clampedCols.toString())
            .addQueryParameter("rows", clampedRows.toString())
            .build()

        val request = Request.Builder().url(url).build()
        val opened = client.wsHttp.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    synchronized(lock) {
                        if (connectionGen != gen) {
                            webSocket.close(1000, "stale")
                            return
                        }
                    }
                    _state.update { it.copy(status = TerminalStatus.Connected, error = null) }
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    synchronized(lock) {
                        if (connectionGen != gen) return
                        emulator.feedBytes(bytes.toByteArray())
                        renderPending = true
                    }
                    scheduleRender()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    synchronized(lock) {
                        if (connectionGen != gen) return
                    }
                    val root = runCatching { OrchJson.parseToJsonElement(text).jsonObject }.getOrNull() ?: return
                    when (root.str("type")) {
                        "exit" -> {
                            synchronized(lock) {
                                if (connectionGen == gen) socket = null
                            }
                            _state.update { it.copy(status = TerminalStatus.Exited) }
                        }
                        "error" -> {
                            val msg = root.str("message") ?: "Terminal error."
                            _state.update { it.copy(error = msg) }
                        }
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                    synchronized(lock) {
                        if (connectionGen != gen) return
                        socket = null
                    }
                    _state.update {
                        if (it.status == TerminalStatus.Connected || it.status == TerminalStatus.Connecting) {
                            it.copy(status = TerminalStatus.Exited)
                        } else {
                            it
                        }
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (t !is java.io.IOException) Sentry.captureException(t)
                    synchronized(lock) {
                        if (connectionGen != gen) return
                        socket = null
                    }
                    val message = if (response != null && !response.isSuccessful) {
                        parseErrorBody(response.code, runCatching { response.body.string() }.getOrDefault("")).message
                    } else {
                        t.toApiError().message
                    }
                    _state.update { it.copy(status = TerminalStatus.Disconnected, error = message) }
                }
            }
        )
        synchronized(lock) {
            if (connectionGen == gen) {
                socket = opened
            } else {
                opened.close(1000, "stale")
            }
        }
    }

    fun sendInput(data: String) {
        if (data.isEmpty()) return
        val ws = synchronized(lock) { socket } ?: return
        // Cloud /cloud/terminal uses raw binary WebSocket frames for PTY I/O.
        ws.send(data.encodeUtf8())
    }

    fun resize(cols: Int, rows: Int) {
        val c = cols.coerceIn(VtTerminalEmulator.MIN_COLS, VtTerminalEmulator.MAX_COLS)
        val r = rows.coerceIn(VtTerminalEmulator.MIN_ROWS, VtTerminalEmulator.MAX_ROWS)
        val ws = synchronized(lock) {
            if (c == currentCols && r == currentRows) return
            currentCols = c
            currentRows = r
            emulator.resize(c, r)
            renderPending = true
            socket
        }
        scheduleRender()
        if (ws == null) return
        val payload = OrchJson.encodeToString(
            buildJsonObject {
                put("type", "resize")
                put("cols", c)
                put("rows", r)
            }
        )
        ws.send(payload)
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
        val ws = synchronized(lock) {
            connectionGen++
            val existing = socket
            socket = null
            existing
        } ?: return
        ws.send(OrchJson.encodeToString(buildJsonObject { put("type", "close") }))
        ws.close(1000, "closed")
        _state.update { it.copy(status = TerminalStatus.Disconnected) }
    }

    private fun scheduleRender() {
        synchronized(lock) {
            if (renderJob?.isActive == true) return
            renderJob = renderScope.launch {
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
        renderScope.cancel()
    }

    private companion object {
        const val DEFAULT_COLS = 80
        const val DEFAULT_ROWS = 24
        const val RENDER_INTERVAL_MS = 32L
    }
}

private fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
