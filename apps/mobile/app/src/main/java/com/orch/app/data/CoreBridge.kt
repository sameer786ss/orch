package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.protocol.BootstrapResponseDto
import com.orch.app.protocol.BudgetStatusDto
import com.orch.app.protocol.ChatActionResponseDto
import com.orch.app.protocol.ChatSendRequestDto
import com.orch.app.protocol.ChatSessionActionRequestDto
import com.orch.app.protocol.ComposioConnectRequestDto
import com.orch.app.protocol.ComposioConnectResponseDto
import com.orch.app.protocol.ComposioToolkitDto
import com.orch.app.protocol.CreateProjectRequestDto
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.DirEntryDto
import com.orch.app.protocol.FileContentResponseDto
import com.orch.app.protocol.FileDiffDocumentDto
import com.orch.app.protocol.FileSearchMatchDto
import com.orch.app.protocol.OrchClient
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.ProjectDto
import com.orch.app.protocol.SessionHistoryResponseDto
import com.orch.app.protocol.SessionPageResponseDto
import com.orch.app.protocol.UiStreamEvent
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.runCatchingSuspend
import io.ktor.client.HttpClient
import io.ktor.client.plugins.websocket.ClientWebSocketSession
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readBytes
import io.ktor.websocket.readText
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.consumeEach
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.File
import java.util.concurrent.ConcurrentHashMap

class CoreBridge(authManager: AuthManager) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val authedHttp: HttpClient = OrchNetwork.authenticatedKtor(
        baseUrl = BuildConfig.CLOUD_API_URL,
        tokenLoader = { forceRefresh -> authManager.getValidToken(forceRefresh) },
    )

    val api = OrchClient(
        http = authedHttp,
        baseUrlProvider = { BuildConfig.CLOUD_API_URL },
    )

    private data class TerminalConnection(
        val session: ClientWebSocketSession,
        val outgoing: Channel<Frame>,
        val readJob: Job,
        val writeJob: Job,
    )

    private var userEventJob: Job? = null
    private var dictationSession: ClientWebSocketSession? = null
    private var dictationOut: Channel<Frame>? = null
    private var dictationReadJob: Job? = null
    private var dictationWriteJob: Job? = null
    private val terminalConnections = ConcurrentHashMap<String, TerminalConnection>()
    private val fileIndexCache = ConcurrentHashMap<String, List<DirEntryDto>>()

    init {
        authManager.setOnSessionResetListener {
            api.clearAuthCache()
            fileIndexCache.clear()
        }
    }

    // ---- Bootstrap, Budget & Projects ----

    suspend fun bootstrap(): BootstrapResponseDto = api.bootstrap()

    suspend fun budget(): BudgetStatusDto = api.budget()

    suspend fun projects(): List<ProjectDto> = api.listProjects()

    suspend fun createProject(name: String, repoUrl: String?, workspace: String?): ProjectDto =
        api.createProject(CreateProjectRequestDto(name = name, repoUrl = repoUrl, workspaceUri = workspace))

    suspend fun deleteProject(projectId: String) {
        api.deleteProject(projectId)
    }

    suspend fun warmProject(projectId: String) {
        runCatchingSuspend { api.warmProject(projectId) }
    }

    // ---- Sessions & Server-Reduced Chat ----

    suspend fun sessionsPage(
        workspace: String? = null,
        limit: Int = 50,
        cursor: String? = null,
    ): SessionPageResponseDto = api.listSessions(workspaceUri = workspace, limit = limit, cursor = cursor)

    suspend fun loadSession(
        sessionId: String,
        limit: Int = 200,
        before: Long? = null,
    ): SessionHistoryResponseDto = api.sessionHistory(id = sessionId, limit = limit, before = before)

    suspend fun loadSessionDiff(sessionId: String, toolCallId: String): FileDiffDocumentDto =
        api.sessionDiff(id = sessionId, toolCallId = toolCallId)

    suspend fun deleteSession(sessionId: String) {
        api.deleteSession(sessionId)
    }

    suspend fun cancelChat(sessionId: String) {
        api.abortChat(ChatSessionActionRequestDto(sessionId = sessionId))
    }

    suspend fun sendChat(req: ChatSendRequestDto): ChatActionResponseDto = api.sendChat(req)

    fun streamChatView(req: ChatSendRequestDto): Flow<UiStreamEvent> = api.streamChatView(req)

    fun attachChatViewStream(sessionId: String): Flow<UiStreamEvent> = api.attachChatViewStream(sessionId)

    // ---- Files & Uploads ----

    suspend fun uploadFile(
        workspaceUri: String,
        sessionId: String,
        path: String,
        mime: String,
        name: String? = null,
    ) = api.uploadFile(
        workspaceUri = workspaceUri,
        sessionId = sessionId,
        bytes = File(path).readBytes(),
        mime = mime,
        name = name,
    )

    suspend fun downloadUploadToFile(workspaceUri: String, key: String, destPath: String) {
        val bytes = api.downloadUpload(workspaceUri, key)
        val out = File(destPath)
        out.parentFile?.mkdirs()
        out.writeBytes(bytes)
    }

    fun invalidateFileCache(workspace: String) {
        fileIndexCache.remove(workspace)
    }

    private suspend fun getWorkspaceFileIndex(workspace: String): List<DirEntryDto> =
        fileIndexCache[workspace] ?: api.listFiles(workspace).entries.also {
            fileIndexCache[workspace] = it
        }

    suspend fun searchFileNames(workspace: String, query: String, limit: Int): List<FileSearchMatchDto> {
        val trimmed = query.trim().lowercase()
        val entries = getWorkspaceFileIndex(workspace)
        return entries
            .asSequence()
            .filter { !it.isDir && (trimmed.isEmpty() || it.path.lowercase().contains(trimmed)) }
            .take(limit)
            .map { FileSearchMatchDto(path = it.path, line = null, text = null) }
            .toList()
    }

    suspend fun files(workspace: String, query: String, limit: Int): List<FileSearchMatchDto> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            return searchFileNames(workspace, "", limit)
        }
        val nameMatches = searchFileNames(workspace, trimmed, limit)
        val contentMatches = api.searchFiles(workspace, trimmed).matches
        if (nameMatches.isEmpty()) return contentMatches.take(limit)
        val seen = HashSet<String>(nameMatches.size)
        val combined = ArrayList<FileSearchMatchDto>(minOf(limit, nameMatches.size + contentMatches.size))
        for (m in nameMatches) {
            seen.add(m.path)
            combined.add(m)
            if (combined.size >= limit) return combined
        }
        for (m in contentMatches) {
            if (m.line != null || seen.add(m.path)) {
                combined.add(m)
                if (combined.size >= limit) break
            }
        }
        return combined
    }

    suspend fun fileTree(workspace: String, dir: String?): Pair<List<DirEntryDto>, Boolean> {
        val res = api.listFiles(workspace, dir)
        if (dir.isNullOrBlank()) {
            fileIndexCache[workspace] = res.entries
        }
        return res.entries to res.truncated
    }

    suspend fun fileText(workspace: String, path: String): FileContentResponseDto =
        api.readFileContent(workspace, path)

    suspend fun fileBinaryToFile(workspace: String, path: String, destPath: String) {
        val bytes = api.readFileBytes(workspace, path)
        val out = File(destPath)
        out.parentFile?.mkdirs()
        out.writeBytes(bytes)
    }

    // ---- Connectors ----

    suspend fun connectors(): List<ComposioToolkitDto> = api.composioToolkits().toolkits

    suspend fun connectConnector(toolkit: String, callbackUrl: String? = null): ComposioConnectResponseDto =
        api.composioConnect(ComposioConnectRequestDto(toolkit = toolkit, callbackUrl = callbackUrl))

    suspend fun disconnectConnector(connectionId: String) {
        api.composioDisconnect(connectionId)
    }

    // ---- Normalized Dictation WS ----

    suspend fun dictationStart(onEvent: (DictationEvent) -> Unit) {
        dictationCancel()
        val ticket = api.transcribeTicket()
        val session = api.openDictationSession(ticket.wsPath)
        val outgoing = Channel<Frame>(Channel.UNLIMITED)
        dictationSession = session
        dictationOut = outgoing

        dictationWriteJob = scope.launch {
            runCatchingSuspend {
                for (frame in outgoing) {
                    session.send(frame)
                }
            }
        }
        dictationReadJob = scope.launch {
            try {
                session.incoming.consumeEach { frame ->
                    if (frame is Frame.Text) {
                        runCatching {
                            OrchJson.decodeFromString(DictationEvent.serializer(), frame.readText())
                        }.onSuccess(onEvent)
                    }
                }
                onEvent(DictationEvent.Stopped)
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                onEvent(DictationEvent.Error(t.message ?: "Dictation stream disconnected"))
            } finally {
                if (dictationSession === session) {
                    dictationSession = null
                    dictationOut = null
                }
                outgoing.close()
            }
        }
    }

    fun dictationPushPcm(pcm16: ByteArray) {
        dictationOut?.trySend(Frame.Binary(true, pcm16))
    }

    fun dictationStop() {
        val session = dictationSession ?: return
        val outgoing = dictationOut
        dictationSession = null
        dictationOut = null
        outgoing?.trySend(Frame.Text("""{"type":"Terminate"}"""))
        outgoing?.close()
        scope.launch {
            dictationWriteJob?.join()
            runCatchingSuspend { session.close(CloseReason(CloseReason.Codes.NORMAL, "Stopped")) }
        }
    }

    fun dictationCancel() {
        dictationReadJob?.cancel()
        dictationReadJob = null
        dictationWriteJob?.cancel()
        dictationWriteJob = null
        dictationOut?.close()
        dictationOut = null
        val session = dictationSession
        dictationSession = null
        if (session != null) {
            scope.launch { runCatchingSuspend { session.close(CloseReason(CloseReason.Codes.NORMAL, "Cancelled")) } }
        }
    }

    // ---- Interactive PTY Terminal WS ----

    suspend fun terminalOpen(
        id: String,
        workspace: String,
        cols: Int,
        rows: Int,
        onOpen: () -> Unit,
        onData: (ByteArray) -> Unit,
        onExit: () -> Unit,
    ) {
        terminalClose(id)
        val session = api.openTerminalSession(workspace, cols, rows)
        val outgoing = Channel<Frame>(Channel.UNLIMITED)
        val writeJob = scope.launch {
            runCatchingSuspend {
                for (frame in outgoing) {
                    session.send(frame)
                }
            }
        }
        lateinit var conn: TerminalConnection
        val readJob = scope.launch {
            try {
                session.incoming.consumeEach { frame ->
                    when (frame) {
                        is Frame.Binary -> onData(frame.readBytes())
                        is Frame.Text -> onData(frame.readText().toByteArray(Charsets.UTF_8))
                        else -> Unit
                    }
                }
            } finally {
                outgoing.close()
                writeJob.cancel()
                terminalConnections.remove(id, conn)
                onExit()
            }
        }
        conn = TerminalConnection(session = session, outgoing = outgoing, readJob = readJob, writeJob = writeJob)
        terminalConnections[id] = conn
        onOpen()
    }

    fun terminalSendBytes(id: String, data: ByteArray) {
        terminalConnections[id]?.outgoing?.trySend(Frame.Binary(true, data))
    }

    fun terminalResize(id: String, cols: Int, rows: Int) {
        terminalConnections[id]?.outgoing?.trySend(
            Frame.Text("""{"type":"resize","cols":$cols,"rows":$rows}"""),
        )
    }

    fun terminalClose(id: String) {
        val conn = terminalConnections.remove(id) ?: return
        conn.readJob.cancel()
        conn.writeJob.cancel()
        conn.outgoing.close()
        scope.launch {
            runCatchingSuspend { conn.session.close(CloseReason(CloseReason.Codes.NORMAL, "Closed")) }
        }
    }

    // ---- User Event SSE ----

    fun startUserEvents(onEvent: (UserEvent) -> Unit) {
        userEventJob?.cancel()
        userEventJob = scope.launch {
            while (isActive) {
                var hadError = false
                api.streamUserEvents()
                    .catch { hadError = true }
                    .collect { onEvent(it) }
                if (!isActive) break
                delay(if (hadError) 3_000L else 1_000L)
            }
        }
    }

    fun shutdown() {
        userEventJob?.cancel()
        dictationCancel()
        terminalConnections.keys.toList().forEach(::terminalClose)
        authedHttp.close()
        scope.cancel()
    }
}
