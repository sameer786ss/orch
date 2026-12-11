package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.data.OrchHttp.executeCancellable
import com.orch.app.protocol.AttachmentView
import com.orch.app.protocol.BlobRef
import com.orch.app.protocol.BootstrapResponse
import com.orch.app.protocol.BudgetDto
import com.orch.app.protocol.CloudDirListing
import com.orch.app.protocol.CloudFileContent
import com.orch.app.protocol.CloudFileEntry
import com.orch.app.protocol.CloudFileListResponse
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.ConnectorAccountDto
import com.orch.app.protocol.ConnectorAccountsResponse
import com.orch.app.protocol.ConnectorCatalogEntry
import com.orch.app.protocol.ConnectorConnectRequest
import com.orch.app.protocol.CreateProjectRequest
import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.RedirectUrlResponse
import com.orch.app.protocol.SessionPageResponse
import com.orch.app.protocol.SessionPatch
import com.orch.app.protocol.SessionRecordPage
import com.orch.app.protocol.SessionStreamEvent
import com.orch.app.protocol.StartTurnRequest
import com.orch.app.protocol.StartTurnResponse
import com.orch.app.protocol.TerminalResizeMessage
import com.orch.app.protocol.TerminalTicketResponse
import com.orch.app.protocol.TranscribeTicketResponse
import com.orch.app.protocol.UserEvent
import io.sentry.Breadcrumb
import io.sentry.Sentry
import io.sentry.SentryLevel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.File
import java.io.FileOutputStream
import java.util.ArrayDeque
import java.util.concurrent.ConcurrentHashMap

@Serializable
private data class TerminalTypeEnvelope(
    val type: String = "",
    val message: String? = null
)

class CoreBridge(
    private val authManager: AuthManager
) {
    private val baseHttpUrl: HttpUrl = BuildConfig.GCP_FUNCTIONS_URL.trimEnd('/').toHttpUrl()
    private val reducer = SessionReducer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var userEventsJob: Job? = null
    private var sessionStreamJob: Job? = null

    private val terminalSockets = ConcurrentHashMap<String, TerminalSocketHandle>()

    private val dictationLock = Any()
    private var dictationSocket: WebSocket? = null
    private val dictationQueue = ArrayDeque<ByteArray>()
    private var dictationOpen = false
    private var dictationStopPending = false
    private var dictationGen = 0L

    private class TerminalSocketHandle(
        @Volatile var ws: WebSocket? = null,
        @Volatile var closedByClient: Boolean = false
    )

    private fun apiUrl(
        vararg segments: String,
        configure: HttpUrl.Builder.() -> Unit = {}
    ): HttpUrl = baseHttpUrl.newBuilder().apply {
        for (segment in segments) addPathSegment(segment)
        configure()
    }.build()

    private suspend fun authorizedRequest(
        builder: Request.Builder,
        forceRefresh: Boolean = false
    ): Request {
        val token = authManager.getValidToken(forceRefresh)
        return builder
            .header("Authorization", "Bearer $token")
            .build()
    }

    private suspend fun <T> executeAuthorized(
        client: OkHttpClient = OrchHttp.client,
        buildRequest: (Request.Builder) -> Request.Builder,
        block: suspend (Response) -> T
    ): T {
        val firstReq = authorizedRequest(buildRequest(Request.Builder()), forceRefresh = false)
        var needsRetry = false
        val firstResult = client.executeCancellable(firstReq) { resp ->
            if (resp.code == 401) {
                needsRetry = true
                null
            } else {
                block(resp)
            }
        }
        if (!needsRetry) {
            @Suppress("UNCHECKED_CAST")
            return firstResult as T
        }
        val retryReq = authorizedRequest(buildRequest(Request.Builder()), forceRefresh = true)
        return client.executeCancellable(retryReq, block)
    }

    private suspend fun getJsonUrl(httpUrl: HttpUrl): String = withContext(Dispatchers.IO) {
        executeAuthorized(buildRequest = { it.url(httpUrl).get() }) { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            raw
        }
    }

    private suspend fun postJsonUrl(
        httpUrl: HttpUrl,
        body: String,
        extraHeaders: Map<String, String> = emptyMap()
    ): Pair<Int, String> = withContext(Dispatchers.IO) {
        val media = "application/json; charset=utf-8".toMediaType()
        executeAuthorized(
            buildRequest = { builder ->
                var b = builder.url(httpUrl).post(body.toRequestBody(media))
                for ((k, v) in extraHeaders) b = b.header(k, v)
                b
            }
        ) { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            resp.code to raw
        }
    }

    private suspend fun deleteUrl(httpUrl: HttpUrl): Unit = withContext(Dispatchers.IO) {
        executeAuthorized(buildRequest = { it.url(httpUrl).delete() }) { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
        }
    }

    suspend fun bootstrap(): BootstrapResponse =
        OrchJson.decodeFromString(getJsonUrl(apiUrl("bootstrap")))

    suspend fun budget(): BudgetDto =
        OrchJson.decodeFromString(getJsonUrl(apiUrl("budget")))

    suspend fun dictationStart(onEvent: (DictationEvent) -> Unit) {
        val gen: Long
        synchronized(dictationLock) {
            dictationGen += 1
            gen = dictationGen
            dictationOpen = false
            dictationStopPending = false
            dictationQueue.clear()
            dictationSocket?.close(1000, "cancelled")
            dictationSocket = null
        }

        val (_, rawTicket) = postJsonUrl(apiUrl("transcribe", "ticket"), "{}")
        if (synchronized(dictationLock) { dictationGen != gen }) return
        val ticket = OrchJson.decodeFromString<TranscribeTicketResponse>(rawTicket).ticket
        val wsUrl = apiUrl("transcribe", "stream") {
            addQueryParameter("ticket", ticket)
        }

        val req = Request.Builder().url(wsUrl).build()
        val ws = OrchHttp.streamingClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val shouldClose = synchronized(dictationLock) {
                    if (dictationGen != gen) {
                        true
                    } else {
                        dictationOpen = true
                        while (dictationQueue.isNotEmpty()) {
                            webSocket.send(dictationQueue.removeFirst().toByteString())
                        }
                        if (dictationStopPending) {
                            dictationStopPending = false
                            webSocket.send("""{"type":"stop"}""")
                        }
                        false
                    }
                }
                if (shouldClose) {
                    webSocket.close(1000, null)
                    return
                }
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "ws.dictation"
                        message = "Dictation stream connected"
                        level = SentryLevel.INFO
                    }
                )
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (synchronized(dictationLock) { dictationGen != gen }) return
                val decoded = runCatching { OrchJson.decodeFromString<DictationEvent>(text) }.getOrNull() ?: return
                val terminal = decoded is DictationEvent.Stopped || decoded is DictationEvent.Error
                if (terminal) {
                    synchronized(dictationLock) {
                        if (dictationGen == gen) {
                            dictationSocket = null
                            dictationOpen = false
                            dictationStopPending = false
                            dictationQueue.clear()
                        }
                    }
                    webSocket.close(1000, null)
                }
                onEvent(decoded)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val active = synchronized(dictationLock) {
                    if (dictationGen != gen) return@synchronized false
                    dictationSocket = null
                    dictationOpen = false
                    dictationStopPending = false
                    dictationQueue.clear()
                    true
                }
                if (active) {
                    Sentry.addBreadcrumb(
                        Breadcrumb().apply {
                            category = "ws.dictation"
                            message = "Dictation stream failed"
                            level = SentryLevel.WARNING
                            setData("error", t.message ?: "unknown")
                        }
                    )
                    onEvent(DictationEvent.Error(t.message ?: "Dictation connection failed."))
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                val active = synchronized(dictationLock) {
                    if (dictationGen != gen) return@synchronized false
                    dictationSocket = null
                    dictationOpen = false
                    dictationStopPending = false
                    dictationQueue.clear()
                    true
                }
                if (active) onEvent(DictationEvent.Stopped)
            }
        })

        synchronized(dictationLock) {
            if (dictationGen == gen) {
                dictationSocket = ws
            } else {
                ws.close(1000, null)
            }
        }
    }

    fun dictationPushPcm(pcm16: ByteArray) {
        if (pcm16.isEmpty()) return
        synchronized(dictationLock) {
            val ws = dictationSocket ?: return
            if (dictationStopPending) return
            if (dictationOpen) {
                ws.send(pcm16.toByteString())
            } else {
                dictationQueue.addLast(pcm16)
            }
        }
    }

    fun dictationStop() {
        synchronized(dictationLock) {
            val ws = dictationSocket ?: return
            if (dictationOpen) {
                ws.send("""{"type":"stop"}""")
            } else {
                dictationStopPending = true
            }
        }
    }

    fun dictationCancel() {
        synchronized(dictationLock) {
            dictationGen += 1
            dictationOpen = false
            dictationStopPending = false
            dictationQueue.clear()
            dictationSocket?.close(1000, "cancelled")
            dictationSocket = null
        }
    }

    suspend fun uploadBlobFile(filePath: String, mimeType: String, name: String): BlobRef =
        withContext(Dispatchers.IO) {
            val file = File(filePath)
            val url = apiUrl("cloud", "blobs") {
                addQueryParameter("name", name)
            }
            val body = file.asRequestBody(mimeType.toMediaType())
            executeAuthorized(buildRequest = { it.url(url).post(body) }) { resp ->
                val raw = resp.body.string()
                if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
                OrchJson.decodeFromString<BlobRef>(raw)
            }
        }

    suspend fun downloadBlobToFile(blobId: String, destPath: String): Long =
        withContext(Dispatchers.IO) {
            downloadUrlToFile(apiUrl("cloud", "blobs", blobId), destPath)
        }

    suspend fun connectorCatalog(): List<ConnectorCatalogEntry> =
        OrchJson.decodeFromString(getJsonUrl(apiUrl("composio", "catalog")))

    suspend fun connectorAccounts(): List<ConnectorAccountDto> =
        OrchJson.decodeFromString<ConnectorAccountsResponse>(getJsonUrl(apiUrl("composio", "accounts"))).accounts

    suspend fun connectConnector(toolkit: String): String {
        val payload = OrchJson.encodeToString(ConnectorConnectRequest(toolkit = toolkit, platform = "mobile"))
        val (_, raw) = postJsonUrl(apiUrl("composio", "connect"), payload)
        return OrchJson.decodeFromString<RedirectUrlResponse>(raw).redirectUrl
    }

    suspend fun disconnectConnector(accountId: String) {
        deleteUrl(apiUrl("composio", "accounts", accountId))
    }

    suspend fun projects(): List<CloudProjectDto> =
        OrchJson.decodeFromString(getJsonUrl(apiUrl("cloud", "projects")))

    suspend fun createProject(name: String, path: String?, repoUrl: String?): CloudProjectDto {
        val payload = OrchJson.encodeToString(
            CreateProjectRequest(
                name = name,
                path = path?.takeIf { it.isNotBlank() },
                repoUrl = repoUrl?.takeIf { it.isNotBlank() }
            )
        )
        val (_, raw) = postJsonUrl(apiUrl("cloud", "projects"), payload)
        return OrchJson.decodeFromString(raw)
    }

    suspend fun deleteProject(projectId: String) {
        deleteUrl(apiUrl("cloud", "projects", projectId))
    }

    suspend fun warmProject(projectId: String) {
        runCatchingSuspend { postJsonUrl(apiUrl("cloud", "projects", projectId, "warm"), "{}") }
    }

    suspend fun sessionsPage(
        workspace: String? = null,
        limit: Int = 50,
        cursor: String? = null
    ): SessionPageResponse {
        val url = apiUrl("cloud", "sessions") {
            addQueryParameter("limit", limit.toString())
            if (!workspace.isNullOrBlank()) addQueryParameter("workspace", workspace)
            if (!cursor.isNullOrBlank()) addQueryParameter("cursor", cursor)
        }
        return OrchJson.decodeFromString(getJsonUrl(url))
    }

    suspend fun deleteSession(sessionId: String) {
        deleteUrl(apiUrl("cloud", "sessions", sessionId))
    }

    suspend fun cancelChat(sessionId: String) {
        postJsonUrl(apiUrl("cloud", "sessions", sessionId, "cancel"), "{}")
    }

    suspend fun files(workspace: String, query: String, limit: Int): List<CloudFileEntry> {
        val url = apiUrl("cloud", "files", "list") {
            addQueryParameter("workspace", workspace)
            addQueryParameter("limit", limit.toString())
            if (query.isNotBlank()) addQueryParameter("query", query)
        }
        return OrchJson.decodeFromString<CloudFileListResponse>(getJsonUrl(url)).files
    }

    suspend fun fileTree(workspace: String, path: String): CloudDirListing {
        val url = apiUrl("cloud", "files", "tree") {
            addQueryParameter("workspace", workspace)
            if (path.isNotBlank()) addQueryParameter("path", path)
        }
        return OrchJson.decodeFromString(getJsonUrl(url))
    }

    suspend fun fileText(workspace: String, path: String): CloudFileContent {
        val url = apiUrl("cloud", "files", "text") {
            addQueryParameter("workspace", workspace)
            addQueryParameter("path", path)
        }
        return OrchJson.decodeFromString(getJsonUrl(url))
    }

    suspend fun fileBinaryToFile(workspace: String, path: String, destPath: String): Long =
        withContext(Dispatchers.IO) {
            val url = apiUrl("cloud", "files", "binary") {
                addQueryParameter("workspace", workspace)
                addQueryParameter("path", path)
            }
            downloadUrlToFile(url, destPath)
        }

    fun startUserEvents(onEvent: (UserEvent) -> Unit) {
        stopUserEvents()
        userEventsJob = scope.launch {
            var lastId: String? = null
            var backoffMs = INITIAL_BACKOFF_MS
            while (isActive) {
                try {
                    streamSse(url = apiUrl("cloud", "events"), lastEventId = lastId) { id, data ->
                        if (id != null) lastId = id
                        if (data.isBlank()) return@streamSse true
                        backoffMs = INITIAL_BACKOFF_MS
                        runCatching { OrchJson.decodeFromString<UserEvent>(data) }
                            .onSuccess { evt ->
                                if (evt !is UserEvent.Heartbeat) onEvent(evt)
                            }
                        true
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: ApiError) {
                    if ((e.status == 401 || e.status == 403) && authManager.user.value == null) {
                        return@launch
                    }
                } catch (_: Throwable) {
                }
                delay(backoffMs)
                backoffMs = (backoffMs * 2).coerceAtMost(MAX_BACKOFF_MS)
            }
        }
    }

    fun stopUserEvents() {
        userEventsJob?.cancel()
        userEventsJob = null
    }

    fun stopSessionStream() {
        sessionStreamJob?.cancel()
        sessionStreamJob = null
    }

    fun shutdown() {
        stopUserEvents()
        stopSessionStream()
        dictationCancel()
        val ids = terminalSockets.keys.toList()
        for (id in ids) terminalClose(id)
        scope.cancel()
    }

    fun resetSession(newSessionId: String = ""): SessionPatch = reducer.reset(newSessionId)

    fun beginOptimisticTurn(
        sessionId: String,
        runId: String,
        text: String,
        attachments: List<AttachmentView>
    ): List<SessionPatch> = reducer.beginOptimisticTurn(sessionId, runId, text, attachments)

    fun abortOptimisticTurn(sessionId: String): List<SessionPatch> = reducer.abortOptimisticTurn(sessionId)

    suspend fun loadSession(sessionId: String, limit: Int): SessionPatch {
        val url = apiUrl("cloud", "sessions", sessionId, "history") {
            addQueryParameter("limit", limit.toString())
        }
        val page = OrchJson.decodeFromString<SessionRecordPage>(getJsonUrl(url))
        return reducer.loadPage(sessionId, page)
    }

    suspend fun loadOlderHistory(sessionId: String, limit: Int): SessionPatch? {
        val earliest = reducer.earliestSeq() ?: return null
        val url = apiUrl("cloud", "sessions", sessionId, "history") {
            addQueryParameter("limit", limit.toString())
            addQueryParameter("before", earliest.toString())
        }
        val page = OrchJson.decodeFromString<SessionRecordPage>(getJsonUrl(url))
        return reducer.prependPage(sessionId, page)
    }

    suspend fun followSession(
        sessionId: String,
        onPatch: (SessionPatch) -> Unit,
        onError: (String) -> Unit
    ) {
        stopSessionStream()
        val job = scope.launch {
            streamSessionLoop(sessionId, startAfterSeq = reducer.lastSeq(), onPatch = onPatch, onError = onError)
        }
        sessionStreamJob = job
        job.join()
    }

    suspend fun sendChat(
        sessionId: String,
        prompt: String,
        model: String,
        workspace: String,
        attachments: List<BlobRef>,
        thinkingEffort: String,
        idempotencyKey: String,
        onPatch: (SessionPatch) -> Unit,
        onError: (String) -> Unit
    ) {
        val body = OrchJson.encodeToString(
            StartTurnRequest(
                prompt = prompt,
                model = model,
                workspace = workspace,
                attachments = attachments,
                thinkingEffort = thinkingEffort,
                platform = "mobile"
            )
        )
        val (_, rawResp) = postJsonUrl(
            httpUrl = apiUrl("cloud", "sessions", sessionId, "turns"),
            body = body,
            extraHeaders = mapOf("Idempotency-Key" to idempotencyKey)
        )
        val accepted = OrchJson.decodeFromString<StartTurnResponse>(rawResp)
        reducer.bindAcceptedTurn(sessionId, accepted.runId, accepted.baseSeq)?.let(onPatch)
        val afterSeq = reducer.lastSeq()
        stopSessionStream()
        val job = scope.launch {
            streamSessionLoop(sessionId, startAfterSeq = afterSeq, onPatch = onPatch, onError = onError)
        }
        sessionStreamJob = job
        job.join()
    }

    private suspend fun streamSessionLoop(
        sessionId: String,
        startAfterSeq: Long,
        onPatch: (SessionPatch) -> Unit,
        onError: (String) -> Unit
    ) {
        var afterSeq = startAfterSeq
        var lastEventId: String? = null
        var backoffMs = INITIAL_BACKOFF_MS
        var finished = false
        var retries = 0

        while (currentJobActive() && !finished) {
            try {
                val url = apiUrl("cloud", "sessions", sessionId, "stream") {
                    addQueryParameter("afterSeq", afterSeq.toString())
                }

                var hitDone = false
                streamSse(url = url, lastEventId = lastEventId) { id, data ->
                    if (data.isBlank()) return@streamSse true

                    val event = runCatching { OrchJson.decodeFromString<SessionStreamEvent>(data) }
                        .onFailure {
                            Sentry.addBreadcrumb(
                                Breadcrumb().apply {
                                    category = "sse.session_stream"
                                    message = "Skipped unrecognized session stream event"
                                    level = SentryLevel.WARNING
                                    setData("session_id", sessionId)
                                }
                            )
                        }
                        .getOrNull() ?: return@streamSse true
                    if (event is SessionStreamEvent.Heartbeat) return@streamSse true

                    val outcome = reducer.applyStreamEvent(sessionId, event)
                    for (patch in outcome.patches) onPatch(patch)

                    backoffMs = INITIAL_BACKOFF_MS
                    retries = 0
                    if (id != null) {
                        lastEventId = id
                        id.toLongOrNull()?.let { if (it > afterSeq) afterSeq = it }
                    }
                    afterSeq = maxOf(afterSeq, reducer.lastSeq())

                    if (outcome.needsResync) {
                        Sentry.addBreadcrumb(
                            Breadcrumb().apply {
                                category = "sse.session_stream"
                                message = "SSE sequence gap detected; resyncing"
                                level = SentryLevel.WARNING
                                setData("session_id", sessionId)
                                setData("after_seq", reducer.lastSeq())
                            }
                        )
                        lastEventId = null
                        afterSeq = reducer.lastSeq()
                        return@streamSse false
                    }
                    if (event is SessionStreamEvent.Done && !event.running) {
                        hitDone = true
                        return@streamSse false
                    }
                    true
                }

                afterSeq = reducer.lastSeq()
                if (hitDone) {
                    finished = true
                    break
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: ApiError) {
                if (e.status in 400..499 && e.status != 401 && e.status != 408 && e.status != 429) {
                    onError(e.message)
                    return
                }
                if ((e.status == 401 || e.status == 403) && authManager.user.value == null) {
                    return
                }
                retries += 1
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "sse.session_stream"
                        message = "Session SSE stream retry"
                        level = SentryLevel.WARNING
                        setData("session_id", sessionId)
                        setData("retry", retries)
                        setData("status", e.status)
                    }
                )
                if (retries >= MAX_STREAM_RETRIES) {
                    onError(e.message)
                    return
                }
            } catch (e: Throwable) {
                retries += 1
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "sse.session_stream"
                        message = "Session SSE network retry"
                        level = SentryLevel.WARNING
                        setData("session_id", sessionId)
                        setData("retry", retries)
                    }
                )
                if (retries >= MAX_STREAM_RETRIES) {
                    onError(e.toApiError().message)
                    return
                }
            }
            delay(backoffMs)
            backoffMs = (backoffMs * 2).coerceAtMost(MAX_BACKOFF_MS)
        }
    }

    private suspend fun currentJobActive(): Boolean = currentCoroutineContext()[Job]?.isActive != false

    private suspend fun streamSse(
        url: HttpUrl,
        lastEventId: String?,
        onEvent: suspend (id: String?, data: String) -> Boolean
    ) = withContext(Dispatchers.IO) {
        executeAuthorized(
            client = OrchHttp.streamingClient,
            buildRequest = { builder ->
                val req = builder
                    .url(url)
                    .header("Accept", "text/event-stream")
                    .header("Cache-Control", "no-cache")
                if (!lastEventId.isNullOrBlank()) req.header("Last-Event-ID", lastEventId)
                req.get()
            }
        ) { r ->
            if (!r.isSuccessful) {
                throw OrchHttp.parseError(r.code, r.body.string())
            }
            val source = r.body.source()
            var eventId: String? = null
            val dataBuf = StringBuilder()

            while (isActive && !source.exhausted()) {
                val line = source.readUtf8Line() ?: break
                if (line.isEmpty()) {
                    if (dataBuf.isNotEmpty()) {
                        val payload = dataBuf.toString()
                        dataBuf.setLength(0)
                        val keepGoing = onEvent(eventId, payload)
                        if (!keepGoing) return@executeAuthorized
                    }
                    continue
                }
                if (line.startsWith(":")) continue
                val colon = line.indexOf(':')
                val field = if (colon >= 0) line.substring(0, colon) else line
                var value = if (colon >= 0) line.substring(colon + 1) else ""
                if (value.startsWith(" ")) value = value.substring(1)

                when (field) {
                    "id" -> eventId = value
                    "data" -> {
                        if (dataBuf.isNotEmpty()) dataBuf.append('\n')
                        dataBuf.append(value)
                    }
                }
            }
            if (isActive && dataBuf.isNotEmpty()) {
                onEvent(eventId, dataBuf.toString())
            }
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
        onError: (String) -> Unit
    ) {
        val (_, rawTicket) = postJsonUrl(apiUrl("cloud", "terminal", "ticket"), "{}")
        val ticket = OrchJson.decodeFromString<TerminalTicketResponse>(rawTicket).ticket
        val wsUrl = apiUrl("cloud", "terminal") {
            addQueryParameter("workspace", workspace)
            addQueryParameter("cols", cols.toString())
            addQueryParameter("rows", rows.toString())
            addQueryParameter("ticket", ticket)
        }

        terminalClose(id)
        val req = Request.Builder().url(wsUrl).build()
        val handle = TerminalSocketHandle()
        terminalSockets[id] = handle
        val ws = OrchHttp.streamingClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "ws.terminal"
                        message = "Terminal WebSocket opened"
                        level = SentryLevel.INFO
                        setData("terminal_id", id)
                        setData("workspace", workspace)
                    }
                )
                onOpen()
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                onData(bytes.toByteArray())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val env = runCatching {
                    OrchJson.decodeFromString<TerminalTypeEnvelope>(text)
                }.getOrNull() ?: return
                when (env.type) {
                    "exit" -> {
                        terminalSockets.remove(id, handle)
                        onExit()
                    }
                    "error" -> {
                        terminalSockets.remove(id, handle)
                        Sentry.addBreadcrumb(
                            Breadcrumb().apply {
                                category = "ws.terminal"
                                message = "Terminal session error"
                                level = SentryLevel.WARNING
                                setData("terminal_id", id)
                                setData("workspace", workspace)
                            }
                        )
                        onError(env.message?.takeIf { it.isNotBlank() } ?: "Terminal session error.")
                    }
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                terminalSockets.remove(id, handle)
                if (!handle.closedByClient) {
                    Sentry.addBreadcrumb(
                        Breadcrumb().apply {
                            category = "ws.terminal"
                            message = "Terminal WebSocket failure"
                            level = SentryLevel.WARNING
                            setData("terminal_id", id)
                            setData("workspace", workspace)
                        }
                    )
                    onError(t.message ?: "Terminal connection failed.")
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                terminalSockets.remove(id, handle)
                if (!handle.closedByClient) {
                    onExit()
                }
            }
        })
        handle.ws = ws
        if (handle.closedByClient) {
            terminalSockets.remove(id, handle)
            ws.close(1000, "closed")
        }
    }

    fun terminalWrite(id: String, data: ByteArray) {
        if (data.isEmpty()) return
        terminalSockets[id]?.ws?.send(data.toByteString())
    }

    fun terminalResize(id: String, cols: Int, rows: Int) {
        val msg = OrchJson.encodeToString(TerminalResizeMessage(cols = cols, rows = rows))
        terminalSockets[id]?.ws?.send(msg)
    }

    fun terminalClose(id: String) {
        val handle = terminalSockets.remove(id) ?: return
        handle.closedByClient = true
        val ws = handle.ws ?: return
        runCatching { ws.send("""{"type":"close"}""") }
        ws.close(1000, "closed")
    }

    private suspend fun downloadUrlToFile(url: HttpUrl, destPath: String): Long {
        val outFile = File(destPath)
        return try {
            executeAuthorized(buildRequest = { it.url(url).get() }) { resp ->
                if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, resp.body.string())
                outFile.parentFile?.mkdirs()
                var total = 0L
                val ctx = currentCoroutineContext()
                resp.body.byteStream().use { input ->
                    FileOutputStream(outFile).use { output ->
                        val buf = ByteArray(16 * 1024)
                        while (true) {
                            ctx.ensureActive()
                            val n = input.read(buf)
                            if (n < 0) break
                            output.write(buf, 0, n)
                            total += n
                        }
                    }
                }
                total
            }
        } catch (failure: Throwable) {
            outFile.delete()
            throw failure
        }
    }

    private companion object {
        const val INITIAL_BACKOFF_MS = 300L
        const val MAX_BACKOFF_MS = 4_000L
        const val MAX_STREAM_RETRIES = 6
    }
}
