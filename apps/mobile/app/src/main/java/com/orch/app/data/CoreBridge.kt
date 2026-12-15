package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.MastraCommandAck
import com.orch.app.protocol.MastraFilePayload
import com.orch.app.protocol.MastraMessagesPage
import com.orch.app.protocol.MastraSessionState
import com.orch.app.protocol.MastraThreadResponse
import com.orch.app.protocol.MastraThreadsResponse
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.TerminalClientFrame
import com.orch.app.protocol.TerminalServerFrame
import com.orch.app.protocol.ThreadInfo
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.bool
import com.orch.app.protocol.model.AgentMode
import com.orch.app.protocol.model.ApiError
import com.orch.app.protocol.model.AuthExchangeRequest
import com.orch.app.protocol.model.AuthExchangeResponse
import com.orch.app.protocol.model.AuthUser
import com.orch.app.protocol.model.BootstrapResponse
import com.orch.app.protocol.model.BudgetStatus
import com.orch.app.protocol.model.ComposioConnectRequest
import com.orch.app.protocol.model.ComposioConnectResponse
import com.orch.app.protocol.model.ComposioToolkitsResponse
import com.orch.app.protocol.model.CreateProjectRequest
import com.orch.app.protocol.model.DirEntry
import com.orch.app.protocol.model.FileContentResponse
import com.orch.app.protocol.model.FileListResponse
import com.orch.app.protocol.model.FileSearchMatch
import com.orch.app.protocol.model.FileSearchResponse
import com.orch.app.protocol.model.Project
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.TranscribeTokenResponse
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.str
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.plugins.ResponseException
import io.ktor.client.plugins.auth.clearAuthTokens
import io.ktor.client.plugins.sse.SSEClientException
import io.ktor.client.plugins.sse.sse
import io.ktor.client.plugins.websocket.ClientWebSocketSession
import io.ktor.client.plugins.websocket.webSocketSession
import io.ktor.client.request.HttpRequestBuilder
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.request.prepareGet
import io.ktor.client.request.put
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
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.net.URLEncoder
import java.util.concurrent.ConcurrentHashMap

class OrchRemoteApi(
    private val http: HttpClient,
    private val wsHttp: HttpClient = http,
    private val baseUrlProvider: () -> String = { BuildConfig.CLOUD_API_URL },
) {
    private val cleanBaseUrl: String get() = baseUrlProvider().trimEnd('/')
    private val controllerBase: String
        get() = "$cleanBaseUrl/api/agent-controller/${OrchConstants.ORCH_AGENT_CONTROLLER_ID}"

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

    suspend fun listProjects(): List<Project> =
        http.get("$cleanBaseUrl/v1/projects").decodeOrThrow()

    suspend fun createProject(req: CreateProjectRequest): Project =
        http.post("$cleanBaseUrl/v1/projects") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun deleteProject(id: String) {
        val resp = http.delete("$cleanBaseUrl/v1/projects/${encodePathSegment(id)}")
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun warmProject(id: String) {
        val resp = http.post("$cleanBaseUrl/v1/projects/${encodePathSegment(id)}/warm")
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun composioToolkits(): ComposioToolkitsResponse =
        http.get("$cleanBaseUrl/v1/composio/toolkits").decodeOrThrow()

    suspend fun composioConnect(req: ComposioConnectRequest): ComposioConnectResponse =
        http.post("$cleanBaseUrl/v1/composio/connect") {
            contentType(ContentType.Application.Json)
            setBody(req)
        }.decodeOrThrow()

    suspend fun composioDisconnect(id: String) {
        val resp = http.delete("$cleanBaseUrl/v1/composio/connections/${encodePathSegment(id)}")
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
        http.post("$cleanBaseUrl/v1/transcribe/token").decodeOrThrow()

    suspend fun listThreads(
        userId: String,
        workspaceUri: String? = null,
        limit: Int = 100,
    ): List<ThreadInfo> {
        val resp = http.get("$controllerBase/sessions/$userId/threads") {
            parameter("limit", limit)
            if (!workspaceUri.isNullOrBlank()) {
                parameter("tags", OrchJson.encodeToString(mapOf("workspaceUri" to workspaceUri)))
            }
        }
        return resp.decodeOrThrow<MastraThreadsResponse>().threads
    }

    suspend fun listThreadMessages(
        userId: String,
        threadId: String,
        page: Int = 0,
        perPage: Int = 80,
    ): MastraMessagesPage {
        val sessionId = "$userId:$threadId"
        val resp = http.get("$controllerBase/sessions/$sessionId/threads/$threadId/messages") {
            parameter("page", page)
            parameter("perPage", perPage)
            parameter("orderBy[field]", "createdAt")
            parameter("orderBy[direction]", "DESC")
        }
        return resp.decodeOrThrow()
    }

    suspend fun createControllerSession(
        userId: String,
        threadId: String,
        workspaceUri: String,
    ) {
        val sessionId = "$userId:$threadId"
        val body = buildJsonObject {
            put("sessionId", sessionId)
            put("resourceId", userId)
            put("threadId", threadId)
            put("tags", buildJsonObject { put("workspaceUri", workspaceUri) })
        }
        val resp = http.post("$controllerBase/sessions") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun sessionState(userId: String, threadId: String): MastraSessionState {
        val sessionId = "$userId:$threadId"
        return http.get("$controllerBase/sessions/$sessionId") {
            parameter("threadId", threadId)
        }.decodeOrThrow()
    }

    suspend fun setSessionState(userId: String, threadId: String, updates: JsonObject) {
        val sessionId = "$userId:$threadId"
        val resp = http.put("$controllerBase/sessions/$sessionId/state") {
            contentType(ContentType.Application.Json)
            setBody(buildJsonObject { put("state", updates) })
        }
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun switchMode(userId: String, threadId: String, modeId: AgentMode) {
        val sessionId = "$userId:$threadId"
        val resp = http.post("$controllerBase/sessions/$sessionId/mode") {
            contentType(ContentType.Application.Json)
            setBody(buildJsonObject { put("modeId", modeId.value) })
        }
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun switchModel(
        userId: String,
        threadId: String,
        modelId: String,
        thinkingLevel: ThinkingLevel?,
    ) {
        val sessionId = "$userId:$threadId"
        val body = buildJsonObject {
            put("modelId", modelId)
            if (thinkingLevel != null) put("thinkingLevel", thinkingLevel.value)
        }
        val resp = http.post("$controllerBase/sessions/$sessionId/model") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun sendOrFollowUpMessage(
        userId: String,
        threadId: String,
        content: String,
        files: List<MastraFilePayload>,
        workspaceUri: String,
        followUp: Boolean,
    ) {
        val sessionId = "$userId:$threadId"
        val endpoint = if (followUp) "follow-up" else "messages"
        val body = buildJsonObject {
            put("message", content)
            if (files.isNotEmpty()) {
                put("files", OrchJson.encodeToJsonElement(
                    kotlinx.serialization.builtins.ListSerializer(MastraFilePayload.serializer()),
                    files,
                ))
            }
            put("requestContext", buildJsonObject { put("workspaceUri", workspaceUri) })
        }
        val resp = http.post("$controllerBase/sessions/$sessionId/$endpoint") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun abortRun(userId: String, threadId: String) {
        val sessionId = "$userId:$threadId"
        val resp = http.post("$controllerBase/sessions/$sessionId/abort")
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    suspend fun approveToolCall(
        userId: String,
        threadId: String,
        toolCallId: String,
        approved: Boolean,
        alwaysAllowCategory: Boolean,
    ): MastraCommandAck {
        val sessionId = "$userId:$threadId"
        val body = buildJsonObject {
            put("toolCallId", toolCallId)
            put("approved", approved)
            if (alwaysAllowCategory) put("alwaysAllowCategory", true)
        }
        return http.post("$controllerBase/sessions/$sessionId/tool-approval") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }.decodeOrThrow()
    }

    suspend fun respondToolSuspension(
        userId: String,
        threadId: String,
        toolCallId: String,
        resumeData: JsonElement,
    ): MastraCommandAck {
        val sessionId = "$userId:$threadId"
        val body = buildJsonObject {
            put("toolCallId", toolCallId)
            put("resumeData", resumeData)
        }
        return http.post("$controllerBase/sessions/$sessionId/tool-suspension") {
            contentType(ContentType.Application.Json)
            setBody(body)
        }.decodeOrThrow()
    }

    suspend fun cloneThread(userId: String, sourceThreadId: String): MastraThreadResponse {
        val sessionId = "$userId:$sourceThreadId"
        val resp = http.post("$controllerBase/sessions/$sessionId/threads/clone") {
            contentType(ContentType.Application.Json)
            setBody(buildJsonObject { put("sourceThreadId", sourceThreadId) })
        }
        return resp.decodeOrThrow()
    }

    suspend fun deleteThread(userId: String, threadId: String) {
        val sessionId = "$userId:$threadId"
        val resp = http.delete("$controllerBase/sessions/$sessionId/threads/$threadId")
        if (resp.status.value !in 200..299) throw toApiErrorResponse(resp)
    }

    fun streamSessionEvents(userId: String, threadId: String): Flow<JsonObject> =
        streamSse(JsonObject.serializer()) {
            url("$controllerBase/sessions/$userId:$threadId/stream")
            parameter("displayState", "false")
        }

    private suspend fun streamBytesToChannel(
        requestBuilder: HttpRequestBuilder.() -> Unit,
        block: suspend (ByteReadChannel) -> Unit,
    ) {
        try {
            http.prepareGet(requestBuilder).execute { resp ->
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
            http.sse(request = requestBuilder) {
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

    fun streamUserEvents(
        workspaceUri: String? = null,
        lastEventId: String? = null,
    ): Flow<UserEvent> = streamSse(UserEvent.serializer()) {
        url("$cleanBaseUrl/v1/events")
        if (workspaceUri != null) parameter("workspaceUri", workspaceUri)
        if (!lastEventId.isNullOrBlank()) header(HttpHeaders.LastEventID, lastEventId)
    }

    private fun wsBaseUrl(): String =
        cleanBaseUrl.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://")

    suspend fun openAssemblyAiSession(token: String): ClientWebSocketSession {
        val encoded = URLEncoder.encode(token, "UTF-8")
        return wsHttp.webSocketSession {
            method = HttpMethod.Get
            url("wss://streaming.assemblyai.com/v3/ws?sample_rate=16000&format_turns=true&token=$encoded")
        }
    }

    suspend fun openTerminalSession(
        workspaceUri: String,
        cols: Int,
        rows: Int,
    ): ClientWebSocketSession =
        http.webSocketSession {
            method = HttpMethod.Get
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
    private var dictationSession: ClientWebSocketSession? = null
    private var dictationOut: Channel<Frame>? = null
    private var dictationReadJob: Job? = null
    private var dictationWriteJob: Job? = null
    private val terminalConnections = ConcurrentHashMap<String, TerminalConnection>()
    private val fileIndexCache = ConcurrentHashMap<String, List<DirEntry>>()

    init {
        authManager.setOnSessionResetListener {
            api.clearAuthCache()
            fileIndexCache.clear()
        }
    }

    fun currentUserId(): String? = authManager.user.value?.id

    fun invalidateFileCache(workspace: String) {
        fileIndexCache.remove(workspace)
    }

    private suspend fun getWorkspaceFileIndex(workspace: String): List<DirEntry> =
        fileIndexCache[workspace] ?: api.listFiles(workspace).propertyEntries.also {
            fileIndexCache[workspace] = it
        }

    suspend fun searchFileNames(workspace: String, query: String, limit: Int): List<FileSearchMatch> {
        val trimmed = query.trim().lowercase()
        val entries = getWorkspaceFileIndex(workspace)
        return entries
            .asSequence()
            .filter { !it.isDir && (trimmed.isEmpty() || it.path.lowercase().contains(trimmed)) }
            .take(limit)
            .map { FileSearchMatch(path = it.path, line = null, text = null) }
            .toList()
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
        publicWsHttp.close()
        scope.cancel()
    }
}
