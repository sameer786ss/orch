package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.protocol.AttachmentRefDto
import com.orch.app.protocol.BootstrapResponseDto
import com.orch.app.protocol.BudgetStatusDto
import com.orch.app.protocol.ChatActionResponseDto
import com.orch.app.protocol.ChatSendRequestDto
import com.orch.app.protocol.ChatSessionActionRequestDto
import com.orch.app.protocol.ComposioConnectRequestDto
import com.orch.app.protocol.ComposioConnectResponseDto
import com.orch.app.protocol.ComposioToolkitDto
import com.orch.app.protocol.CreateProjectRequestDto
import com.orch.app.protocol.DictationClientFrame
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.DirEntryDto
import com.orch.app.protocol.FileContentResponseDto
import com.orch.app.protocol.FileDiffDocumentDto
import com.orch.app.protocol.FileSearchMatchDto
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchClient
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.ProjectDto
import com.orch.app.protocol.SessionHistoryResponseDto
import com.orch.app.protocol.SessionPageResponseDto
import com.orch.app.protocol.SessionSummaryDto
import com.orch.app.protocol.TerminalClientFrame
import com.orch.app.protocol.TerminalServerFrame
import com.orch.app.protocol.ThinkingLevel
import com.orch.app.protocol.UiStreamEvent
import com.orch.app.protocol.UpdateSessionModelRequestDto
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.WsTicketPurpose
import com.orch.app.protocol.WsTicketRequestDto
import com.orch.app.protocol.runCatchingSuspend
import io.ktor.client.HttpClient
import io.ktor.client.plugins.websocket.ClientWebSocketSession
import io.ktor.http.ContentType
import io.ktor.http.content.OutgoingContent
import io.ktor.utils.io.ByteWriteChannel
import io.ktor.utils.io.jvm.javaio.copyTo
import io.ktor.utils.io.writeFully
import io.ktor.websocket.CloseReason
import io.ktor.websocket.Frame
import io.ktor.websocket.close
import io.ktor.websocket.readBytes
import io.ktor.websocket.readText
import io.sentry.SentryLevel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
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
import kotlinx.coroutines.withContext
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

    suspend fun updateSessionModel(
        sessionId: String,
        model: String? = null,
        thinkingLevel: ThinkingLevel? = null,
    ): SessionSummaryDto = api.updateSessionModel(
        id = sessionId,
        req = UpdateSessionModelRequestDto(model = model, thinkingLevel = thinkingLevel),
    )

    suspend fun deleteSession(sessionId: String) {
        api.deleteSession(sessionId)
    }

    suspend fun cancelChat(sessionId: String) {
        api.abortChat(ChatSessionActionRequestDto(sessionId = sessionId))
    }

    suspend fun sendChat(req: ChatSendRequestDto): ChatActionResponseDto = api.sendChat(req)

    fun streamChatView(req: ChatSendRequestDto): Flow<UiStreamEvent> = api.streamChatView(req)

    fun attachChatViewStream(
        sessionId: String,
        includeHistory: Boolean? = null,
    ): Flow<UiStreamEvent> = api.attachChatViewStream(id = sessionId, includeHistory = includeHistory)

    // ---- Streaming Files & Uploads ----

    suspend fun uploadFile(
        workspaceUri: String,
        sessionId: String,
        path: String,
        mime: String,
        name: String? = null,
    ): AttachmentRefDto {
        val source = File(path)
        val parsedType = ContentType.parse(mime)
        val streamingBody = object : OutgoingContent.WriteChannelContent() {
            override val contentType: ContentType = parsedType
            override val contentLength: Long = source.length()

            override suspend fun writeTo(channel: ByteWriteChannel) {
                withContext(Dispatchers.IO) {
                    val buf = ByteArray(STREAM_BUFFER_BYTES)
                    source.inputStream().use { input ->
                        while (true) {
                            val read = input.read(buf)
                            if (read < 0) break
                            channel.writeFully(buf, 0, read)
                        }
                    }
                }
            }
        }
        return api.uploadFile(
            workspaceUri = workspaceUri,
            sessionId = sessionId,
            content = streamingBody,
            name = name,
        )
    }

    suspend fun downloadUploadToFile(workspaceUri: String, key: String, destPath: String) {
        val out = File(destPath)
        out.parentFile?.mkdirs()
        api.downloadUploadToChannel(workspaceUri, key) { channel ->
            withContext(Dispatchers.IO) {
                out.outputStream().use { output ->
                    channel.copyTo(output)
                }
            }
        }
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
        val out = File(destPath)
        out.parentFile?.mkdirs()
        api.readFileToChannel(workspace, path) { channel ->
            withContext(Dispatchers.IO) {
                out.outputStream().use { output ->
                    channel.copyTo(output)
                }
            }
        }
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
        val ticket = api.createWsTicket(WsTicketRequestDto(purpose = WsTicketPurpose.TRANSCRIBE))
        val session = api.openDictationSession(ticket.wsPath)
        val outgoing = Channel<Frame>(Channel.UNLIMITED)
        dictationSession = session
        dictationOut = outgoing

        dictationWriteJob = scope.launch {
            runCatchingSuspend {
                for (frame in outgoing) {
                    session.send(frame)
                }
            }.onFailure { err ->
                OrchSentry.captureError(err, area = "dictation", action = "ws_write")
            }
        }
        dictationReadJob = scope.launch {
            try {
                session.incoming.consumeEach { frame ->
                    if (frame is Frame.Text) {
                        val decoded = OrchJson.decodeFromString(DictationEvent.serializer(), frame.readText())
                        onEvent(decoded)
                    }
                }
                onEvent(DictationEvent.Stopped)
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                OrchSentry.captureError(t, area = "dictation", action = "ws_read")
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
        val terminatePayload = OrchJson.encodeToString(
            DictationClientFrame.serializer(),
            DictationClientFrame.Terminate,
        )
        outgoing?.trySend(Frame.Text(terminatePayload))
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
        onError: (String) -> Unit = {},
    ) {
        terminalClose(id)
        val session = api.openTerminalSession(workspace, cols, rows)
        val outgoing = Channel<Frame>(Channel.UNLIMITED)
        val writeJob = scope.launch {
            runCatchingSuspend {
                for (frame in outgoing) {
                    session.send(frame)
                }
            }.onFailure { err ->
                OrchSentry.captureError(
                    err,
                    area = "terminal",
                    action = "ws_write",
                    extras = mapOf("workspace" to workspace)
                )
            }
        }
        var connRef: TerminalConnection? = null
        val readJob = scope.launch(start = CoroutineStart.LAZY) {
            try {
                session.incoming.consumeEach { frame ->
                    when (frame) {
                        is Frame.Binary -> onData(frame.readBytes())
                        is Frame.Text -> {
                            when (val ctrl = OrchJson.decodeFromString(TerminalServerFrame.serializer(), frame.readText())) {
                                is TerminalServerFrame.Exit -> {
                                    // Server closed PTY cleanly; let finally trigger onExit.
                                    return@consumeEach
                                }
                                is TerminalServerFrame.Error -> {
                                    OrchSentry.captureMessage(
                                        message = ctrl.message,
                                        area = "terminal",
                                        action = "server_error",
                                        extras = mapOf("workspace" to workspace)
                                    )
                                    onError(ctrl.message)
                                }
                            }
                        }
                        else -> Unit
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                OrchSentry.captureError(
                    t,
                    area = "terminal",
                    action = "ws_read",
                    extras = mapOf("workspace" to workspace)
                )
                onError(t.message ?: "Terminal connection lost")
            } finally {
                outgoing.close()
                writeJob.cancel()
                connRef?.let { terminalConnections.remove(id, it) }
                onExit()
            }
        }
        val conn = TerminalConnection(session = session, outgoing = outgoing, readJob = readJob, writeJob = writeJob)
        connRef = conn
        terminalConnections[id] = conn
        onOpen()
        readJob.start()
    }

    fun terminalSendBytes(id: String, data: ByteArray) {
        terminalConnections[id]?.outgoing?.trySend(Frame.Binary(true, data))
    }

    fun terminalResize(id: String, cols: Int, rows: Int) {
        val payload = OrchJson.encodeToString(
            TerminalClientFrame.serializer(),
            TerminalClientFrame.Resize(cols = cols.toLong(), rows = rows.toLong()),
        )
        terminalConnections[id]?.outgoing?.trySend(Frame.Text(payload))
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
            var lastEventId: String? = null
            var consecutiveErrors = 0
            while (isActive) {
                var hadError = false
                var authRejected = false
                api.streamUserEvents(lastEventId = lastEventId)
                    .catch { err ->
                        hadError = true
                        consecutiveErrors += 1
                        if (err is OrchApiException && (err.statusCode == 401 || err.statusCode == 403)) {
                            authRejected = true
                        }
                        OrchSentry.addBreadcrumb(
                            category = "sse.user_events",
                            message = "User event stream error",
                            data = mapOf("consecutiveErrors" to consecutiveErrors, "authRejected" to authRejected),
                            level = SentryLevel.WARNING
                        )
                        if (consecutiveErrors == 1 || consecutiveErrors % 5 == 0) {
                            OrchSentry.captureError(
                                err,
                                area = "sse",
                                action = "user_events",
                                extras = mapOf("consecutiveErrors" to consecutiveErrors)
                            )
                        }
                    }
                    .collect { ev ->
                        consecutiveErrors = 0
                        if (ev.seq > 0L) {
                            lastEventId = ev.seq.toString()
                        }
                        onEvent(ev)
                    }
                if (!isActive || authRejected) break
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

    private companion object {
        const val STREAM_BUFFER_BYTES = 64 * 1024
    }
}
