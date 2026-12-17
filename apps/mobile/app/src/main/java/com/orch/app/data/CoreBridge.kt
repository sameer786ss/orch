package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.TerminalClientFrame
import com.orch.app.protocol.TerminalServerFrame
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.model.ApiError
import com.orch.app.protocol.model.AuthExchangeRequest
import com.orch.app.protocol.model.AuthExchangeResponse
import com.orch.app.protocol.model.AuthUser
import com.orch.app.protocol.model.BootstrapResponse
import com.orch.app.protocol.model.BudgetStatus
import com.orch.app.protocol.model.ComposioConnectRequest
import com.orch.app.protocol.model.ComposioConnectResponse
import com.orch.app.protocol.model.ComposioToolkitsResponse
import com.orch.app.protocol.model.CreateThreadRequest
import com.orch.app.protocol.model.DirEntry
import com.orch.app.protocol.model.FileContentResponse
import com.orch.app.protocol.model.FileListResponse
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.FileSearchResponse
import com.orch.app.protocol.model.OkResponse
import com.orch.app.protocol.model.PushRegisterRequest
import com.orch.app.protocol.model.RegisterWorkspaceRequest
import com.orch.app.protocol.model.RespondInteractionRequest
import com.orch.app.protocol.model.SendPromptRequest
import com.orch.app.protocol.model.StartRunResponse
import com.orch.app.protocol.model.SteerRunRequest
import com.orch.app.protocol.model.ThreadSnapshotResponse
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.model.ToolPolicy
import com.orch.app.protocol.model.TranscribeTokenResponse
import com.orch.app.protocol.model.UpdateThreadRequest
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.protocol.runCatchingSuspend
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.HttpTimeoutConfig
import io.ktor.client.plugins.ResponseException
import io.ktor.client.plugins.auth.clearAuthTokens
import io.ktor.client.plugins.sse.SSEClientException
import io.ktor.client.plugins.sse.sse
import io.ktor.client.plugins.timeout
import io.ktor.client.plugins.websocket.ClientWebSocketSession
import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.prepareGet
import io.ktor.client.request.setBody
import io.ktor.client.request.url
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsChannel
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.contentType
import io.ktor.utils.io.ByteReadChannel
import io.ktor.utils.io.jvm.javaio.copyTo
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
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.random.Random
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import java.io.File
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap

private fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.bool(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.booleanOrNull

class OrchRemoteApi(
    private val http: HttpClient,
    private val wsHttp: HttpClient = http,
    private val baseUrlProvider: () -> String = { BuildConfig.CLOUD_API_URL },
) {
    private val cleanBaseUrl: String get() = baseUrlProvider().trimEnd('/')

    private fun encodePathSegment(segment: String): String =
        URLEncoder.encode(segment, "UTF-8").replace("+", "%20")

    fun clearAuthCache() {
        http.clearAuthTokens()
    }

    private suspend fun toApiErrorResponse(resp: HttpResponse): OrchApiException {
        val raw = runCatching { resp.bodyAsText() }.getOrDefault("")
        val parsed = runCatching { OrchJson.decodeFromString(ApiError.serializer(), raw) }.getOrNull()
        return OrchApiException(
            statusCode = resp.status.value,
            code = parsed?.code ?: "HTTP_${resp.status.value}",
            message = parsed?.error ?: raw.ifBlank { "HTTP ${resp.status.value}" },
        )
    }

    private suspend inline fun <reified T : Any> HttpResponse.decodeOrThrow(): T {
        if (status.value !in 200..299) throw toApiErrorResponse(this)
        return body()
    }

    suspend fun exchangeAuth(req: AuthExchangeRequest): AuthExchangeResponse =
        http.post("$cleanBaseUrl/v1/auth/exchange") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun authMe(): AuthUser =
        http.get("$cleanBaseUrl/v1/auth/me").decodeOrThrow()

    suspend fun bootstrap(): BootstrapResponse =
        http.get("$cleanBaseUrl/v1/bootstrap").decodeOrThrow()

    suspend fun budget(): BudgetStatus =
        http.get("$cleanBaseUrl/v1/budget").decodeOrThrow()

    suspend fun listWorkspaces(): List<WorkspaceRef> =
        http.get("$cleanBaseUrl/v1/workspaces").decodeOrThrow()

    suspend fun registerWorkspace(req: RegisterWorkspaceRequest): WorkspaceRef =
        http.post("$cleanBaseUrl/v1/workspaces") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun warmWorkspace(workspaceUri: String) {
        val resp = http.post("$cleanBaseUrl/v1/workspaces/warm") {
            contentType(ContentType.Application.Json)
            setBody(buildJsonObject { put("workspaceUri", workspaceUri) })
        }
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun listThreads(): List<ThreadSummary> =
        http.get("$cleanBaseUrl/v1/threads").decodeOrThrow()

    suspend fun createThread(req: CreateThreadRequest): ThreadSummary =
        http.post("$cleanBaseUrl/v1/threads") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun getThread(id: String): ThreadSnapshotResponse =
        http.get("$cleanBaseUrl/v1/threads/${encodePathSegment(id)}").decodeOrThrow()

    suspend fun updateThread(id: String, req: UpdateThreadRequest): ThreadSummary =
        http.patch("$cleanBaseUrl/v1/threads/${encodePathSegment(id)}") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun deleteThread(id: String): OkResponse =
        http.delete("$cleanBaseUrl/v1/threads/${encodePathSegment(id)}").decodeOrThrow()

    suspend fun startRun(threadId: String, req: SendPromptRequest): StartRunResponse =
        http.post("$cleanBaseUrl/v1/threads/${encodePathSegment(threadId)}/runs") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun steerRun(threadId: String, req: SteerRunRequest): OkResponse =
        http.post("$cleanBaseUrl/v1/threads/${encodePathSegment(threadId)}/steer") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun cancelRun(runId: String): OkResponse =
        http.post("$cleanBaseUrl/v1/runs/${encodePathSegment(runId)}/cancel").decodeOrThrow()

    suspend fun respondInteraction(interactionId: String, req: RespondInteractionRequest): Interaction =
        http.post("$cleanBaseUrl/v1/interactions/${encodePathSegment(interactionId)}/respond") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun listPolicies(): List<ToolPolicy> =
        http.get("$cleanBaseUrl/v1/policies").decodeOrThrow()

    suspend fun deletePolicy(id: String): OkResponse =
        http.delete("$cleanBaseUrl/v1/policies/${encodePathSegment(id)}").decodeOrThrow()

    suspend fun registerPush(req: PushRegisterRequest): OkResponse =
        http.post("$cleanBaseUrl/v1/push/register") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun composioToolkits(): ComposioToolkitsResponse =
        http.get("$cleanBaseUrl/v1/gateway/composio/toolkits").decodeOrThrow()

    suspend fun composioConnect(req: ComposioConnectRequest): ComposioConnectResponse =
        http.post("$cleanBaseUrl/v1/gateway/composio/connect") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun composioDisconnect(id: String) {
        val resp = http.delete("$cleanBaseUrl/v1/gateway/composio/connections/${encodePathSegment(id)}")
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun listFiles(workspaceUri: String, dir: String? = null): FileListResponse =
        http.get("$cleanBaseUrl/v1/files") {
            parameter("workspaceUri", workspaceUri)
            if (dir != null) parameter("dir", dir)
        }.decodeOrThrow()

    suspend fun searchFiles(workspaceUri: String, query: String): FileSearchResponse =
        http.get("$cleanBaseUrl/v1/files/search") {
            parameter("workspaceUri", workspaceUri)
            parameter("query", query)
        }.decodeOrThrow()

    suspend fun readFileContent(workspaceUri: String, path: String): FileContentResponse =
        http.get("$cleanBaseUrl/v1/files/content") {
            parameter("workspaceUri", workspaceUri)
            parameter("path", path)
        }.decodeOrThrow()

    suspend fun createTranscribeToken(): TranscribeTokenResponse =
        http.post("$cleanBaseUrl/v1/gateway/transcribe/token").decodeOrThrow()

    private suspend fun streamBytesToChannel(
        requestBuilder: HttpRequestBuilder.() -> Unit,
        block: suspend (ByteReadChannel) -> Unit,
    ) {
        try {
            http.prepareGet {
                timeout {
                    socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                    requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                }
                requestBuilder()
            }.execute { resp ->
                if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
                block(resp.bodyAsChannel())
            }
        } catch (e: ResponseException) {
            throw toApiErrorResponse(e.response)
        }
    }

    suspend fun readFileToChannel(
        workspaceUri: String,
        path: String,
        block: suspend (ByteReadChannel) -> Unit,
    ) = streamBytesToChannel({
        url("$cleanBaseUrl/v1/files/content")
        parameter("workspaceUri", workspaceUri)
        parameter("path", path)
        parameter("raw", "true")
    }, block)

    private fun <T> streamSse(
        serializer: KSerializer<T>,
        requestBuilder: HttpRequestBuilder.() -> Unit,
    ): Flow<T> = flow {
        try {
            http.sse(
                request = {
                    timeout {
                        socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                        requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                    }
                    requestBuilder()
                }
            ) {
                incoming.collect { event ->
                    val data = event.data
                    if (data.isNullOrBlank() || data == "heartbeat" || event.event == "heartbeat") {
                        return@collect
                    }
                    try {
                        emit(OrchJson.decodeFromString(serializer, data))
                    } catch (e: SerializationException) {
                        throw OrchApiException(0, "PROTOCOL_ERROR", "Malformed SSE frame: ${e.message}")
                    }
                }
            }
        } catch (e: SSEClientException) {
            val resp = e.response
            if (resp != null) throw toApiErrorResponse(resp)
            throw e.cause ?: e
        }
    }

    fun streamUserEvents(lastEventId: String? = null): Flow<UserEvent> =
        streamSse(UserEvent.serializer()) {
            url("$cleanBaseUrl/v1/events")
            if (!lastEventId.isNullOrBlank()) header(HttpHeaders.LastEventID, lastEventId)
        }

    private fun wsBaseUrl(): String =
        cleanBaseUrl.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://")

    suspend fun openAssemblyAiSession(token: String): ClientWebSocketSession =
        wsHttp.webSocketSession {
            method = HttpMethod.Get
            timeout {
                socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
            }
            url("wss://streaming.assemblyai.com/v3/ws")
            parameter("sample_rate", 16000)
            parameter("format_turns", true)
            parameter("token", token)
        }

    suspend fun openTerminalSession(
        workspaceUri: String,
        cols: Int,
        rows: Int,
    ): ClientWebSocketSession =
        http.webSocketSession {
            method = HttpMethod.Get
            timeout {
                socketTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
                requestTimeoutMillis = HttpTimeoutConfig.INFINITE_TIMEOUT_MS
            }
            url("${wsBaseUrl()}/v1/terminal/ws")
            parameter("workspaceUri", workspaceUri)
            parameter("cols", cols.toString())
            parameter("rows", rows.toString())
        }
}

class CoreBridge(val authManager: AuthManager) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private val authedHttp: HttpClient = OrchNetwork.authenticatedKtor(
        baseUrl = BuildConfig.CLOUD_API_URL,
        tokenLoader = { forceRefresh -> authManager.getValidToken(forceRefresh) },
    )
    private val publicWsHttp: HttpClient = OrchNetwork.publicWsKtor()

    val api = OrchRemoteApi(
        http = authedHttp,
        wsHttp = publicWsHttp,
        baseUrlProvider = { BuildConfig.CLOUD_API_URL },
    )

    private data class TerminalConnection(
        val session: ClientWebSocketSession,
        val outgoing: Channel<Frame>,
        val readJob: Job,
        val writeJob: Job,
    )

    private var userEventJob: Job? = null
    @Volatile
    private var lastEventId: String? = null
    @Volatile
    private var eventsActive = false
    private val userEventChannel = Channel<UserEvent>(Channel.UNLIMITED)
    val userEvents: Flow<UserEvent> = userEventChannel.receiveAsFlow()

    private val dictationLock = Any()
    private var dictationGen = 0L
    private var dictationSession: ClientWebSocketSession? = null
    private var dictationOut: Channel<Frame>? = null
    private var dictationReadJob: Job? = null
    private var dictationWriteJob: Job? = null
    private val terminalConnections = ConcurrentHashMap<String, TerminalConnection>()
    private val fileIndexCache = ConcurrentHashMap<String, List<DirEntry>>()
    private val truncatedWorkspaces: MutableSet<String> = ConcurrentHashMap.newKeySet()

    init {
        authManager.setOnSessionResetListener {
            setEventsActive(false)
            lastEventId = null
            dictationCancel()
            terminalConnections.keys.toList().forEach(::terminalClose)
            api.clearAuthCache()
            fileIndexCache.clear()
            truncatedWorkspaces.clear()
        }
    }

    fun currentUserId(): String? = authManager.user.value?.id

    fun invalidateFileCache(workspace: String) {
        fileIndexCache.remove(workspace)
        truncatedWorkspaces.remove(workspace)
    }

    private suspend fun getWorkspaceFileIndex(workspace: String): Pair<List<DirEntry>, Boolean> {
        val cached = fileIndexCache[workspace]
        if (cached != null) return cached to (workspace in truncatedWorkspaces)
        val res = api.listFiles(workspace)
        fileIndexCache[workspace] = res.propertyEntries
        if (res.truncated) truncatedWorkspaces.add(workspace) else truncatedWorkspaces.remove(workspace)
        return res.propertyEntries to res.truncated
    }

    suspend fun searchFileNames(workspace: String, query: String, limit: Int): List<FileSearchMatch> {
        val trimmed = query.trim().lowercase()
        val (entries, truncated) = getWorkspaceFileIndex(workspace)
        val indexed = entries
            .asSequence()
            .filter { !it.isDir && (trimmed.isEmpty() || it.path.lowercase().contains(trimmed)) }
            .take(limit)
            .map { FileSearchMatch(path = it.path, line = null, text = null) }
            .toList()
        if (trimmed.isEmpty() || (!truncated && indexed.size >= limit)) {
            return indexed
        }
        val remote = runCatchingSuspend { api.searchFiles(workspace, trimmed).matches }
            .getOrDefault(emptyList())
        if (remote.isEmpty()) return indexed
        val seen = indexed.mapTo(HashSet(indexed.size)) { it.path }
        val merged = ArrayList<FileSearchMatch>(limit)
        merged.addAll(indexed)
        for (match in remote) {
            if (seen.add(match.path)) {
                merged.add(FileSearchMatch(path = match.path, line = null, text = null))
                if (merged.size >= limit) break
            }
        }
        return merged
    }

    suspend fun files(workspace: String, query: String, limit: Int): List<FileSearchMatch> {
        val trimmed = query.trim()
        if (trimmed.isEmpty()) {
            return searchFileNames(workspace, "", limit)
        }
        val nameMatches = searchFileNames(workspace, trimmed, limit)
        val contentMatches = api.searchFiles(workspace, trimmed).matches
        if (nameMatches.isEmpty()) return contentMatches.take(limit)
        val seen = HashSet<String>(nameMatches.size)
        val combined = ArrayList<FileSearchMatch>(minOf(limit, nameMatches.size + contentMatches.size))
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

    suspend fun fileTree(workspace: String, dir: String?): Pair<List<DirEntry>, Boolean> {
        val res = api.listFiles(workspace, dir)
        if (dir.isNullOrBlank()) {
            fileIndexCache[workspace] = res.propertyEntries
            if (res.truncated) truncatedWorkspaces.add(workspace) else truncatedWorkspaces.remove(workspace)
        }
        return res.propertyEntries to res.truncated
    }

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

    suspend fun dictationStart(onEvent: (DictationEvent) -> Unit) {
        dictationCancel()
        val tokenResp = api.createTranscribeToken()
        val session = api.openAssemblyAiSession(tokenResp.token)
        val outgoing = Channel<Frame>(Channel.UNLIMITED)
        val gen: Long
        val writeJob = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            runCatchingSuspend {
                for (frame in outgoing) {
                    session.send(frame)
                }
            }.onFailure { err ->
                OrchSentry.captureError(err, area = "dictation", action = "ws_write")
            }
        }
        lateinit var readJob: Job
        synchronized(dictationLock) {
            gen = ++dictationGen
            dictationSession = session
            dictationOut = outgoing
            dictationWriteJob = writeJob
        }
        readJob = scope.launch(start = kotlinx.coroutines.CoroutineStart.LAZY) {
            try {
                session.incoming.consumeEach { frame ->
                    if (frame is Frame.Text) {
                        val obj = OrchJson.decodeFromString(JsonObject.serializer(), frame.readText())
                        when (obj.str("type")) {
                            "Turn" -> {
                                val text = obj.str("transcript")?.trim().orEmpty()
                                if (text.isNotEmpty()) {
                                    val isFinal = obj.bool("end_of_turn") == true &&
                                        obj.bool("turn_is_formatted") != false
                                    onEvent(if (isFinal) DictationEvent.Final(text) else DictationEvent.Partial(text))
                                }
                            }
                            "Termination" -> onEvent(DictationEvent.Stopped)
                            "Error" -> onEvent(DictationEvent.Error(obj.str("error") ?: "Transcription error"))
                        }
                    }
                }
                onEvent(DictationEvent.Stopped)
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                OrchSentry.captureError(t, area = "dictation", action = "ws_read")
                onEvent(DictationEvent.Error(t.message ?: "Dictation stream disconnected"))
            } finally {
                synchronized(dictationLock) {
                    if (dictationGen == gen && dictationSession === session) {
                        dictationSession = null
                        dictationOut = null
                        dictationReadJob = null
                        dictationWriteJob = null
                    }
                }
                outgoing.close()
                writeJob.cancel()
            }
        }
        synchronized(dictationLock) {
            if (dictationGen != gen) {
                outgoing.close()
                writeJob.cancel()
                readJob.cancel()
                scope.launch { runCatchingSuspend { session.close(CloseReason(CloseReason.Codes.NORMAL, "Cancelled")) } }
                return
            }
            dictationReadJob = readJob
        }
        writeJob.start()
        readJob.start()
    }

    fun dictationPushPcm(pcm16: ByteArray) {
        val outgoing = synchronized(dictationLock) { dictationOut }
        outgoing?.trySend(Frame.Binary(true, pcm16))
    }

    fun dictationStop() {
        val session: ClientWebSocketSession
        val outgoing: Channel<Frame>?
        val writeJob: Job?
        synchronized(dictationLock) {
            session = dictationSession ?: return
            outgoing = dictationOut
            writeJob = dictationWriteJob
            dictationGen += 1
            dictationSession = null
            dictationOut = null
            dictationWriteJob = null
        }
        outgoing?.trySend(Frame.Text("""{"type":"Terminate"}"""))
        outgoing?.close()
        scope.launch {
            writeJob?.join()
            runCatchingSuspend { session.close(CloseReason(CloseReason.Codes.NORMAL, "Stopped")) }
        }
    }

    fun dictationCancel() {
        val readJob: Job?
        val writeJob: Job?
        val outgoing: Channel<Frame>?
        val session: ClientWebSocketSession?
        synchronized(dictationLock) {
            dictationGen += 1
            readJob = dictationReadJob
            writeJob = dictationWriteJob
            outgoing = dictationOut
            session = dictationSession
            dictationReadJob = null
            dictationWriteJob = null
            dictationOut = null
            dictationSession = null
        }
        readJob?.cancel()
        writeJob?.cancel()
        outgoing?.close()
        if (session != null) {
            scope.launch { runCatchingSuspend { session.close(CloseReason(CloseReason.Codes.NORMAL, "Cancelled")) } }
        }
    }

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
                                is TerminalServerFrame.Exit -> return@consumeEach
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

    fun setEventsActive(active: Boolean) {
        if (!active) {
            eventsActive = false
            userEventJob?.cancel()
            userEventJob = null
            return
        }
        if (eventsActive && userEventJob?.isActive == true) return
        eventsActive = true
        userEventJob?.cancel()
        userEventJob = scope.launch {
            var consecutiveErrors = 0
            while (isActive && eventsActive) {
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
                        if (!authRejected && (consecutiveErrors == 1 || consecutiveErrors % 5 == 0)) {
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
                        userEventChannel.trySend(ev)
                    }
                if (authRejected) {
                    withContext(Dispatchers.Main.immediate) {
                        authManager.signOut("Session expired. Please sign in again.")
                    }
                    break
                }
                if (!isActive || !eventsActive) break
                val backoffMs = if (hadError) {
                    val base = minOf(30_000L, 1_000L shl minOf(consecutiveErrors - 1, 4))
                    base + Random.nextLong(0L, 500L)
                } else {
                    1_000L
                }
                delay(backoffMs)
            }
        }
    }

    fun shutdown() {
        setEventsActive(false)
        userEventChannel.close()
        dictationCancel()
        terminalConnections.keys.toList().forEach(::terminalClose)
        authedHttp.close()
        publicWsHttp.close()
        scope.cancel()
    }
}
