package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.data.OrchHttp.await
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
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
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
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue

@Serializable
private data class TerminalTypeEnvelope(
    val type: String = "",
    val message: String? = null
)

class CoreBridge(
    private val authManager: AuthManager
) {
    private val baseUrl = BuildConfig.GCP_FUNCTIONS_URL.trimEnd('/')
    private val reducer = SessionReducer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var userEventsJob: Job? = null
    private var sessionStreamJob: Job? = null

    private val terminalSockets = ConcurrentHashMap<String, TerminalSocketHandle>()

    private val dictationLock = Any()
    private var dictationSocket: WebSocket? = null
    private val dictationQueue = ConcurrentLinkedQueue<ByteArray>()
    private var dictationOpen = false
    private var dictationGen = 0L

    private class TerminalSocketHandle(
        val ws: WebSocket,
        @Volatile var closedByClient: Boolean = false
    )

    private suspend fun authorizedRequest(
        builder: Request.Builder,
        forceRefresh: Boolean = false
    ): Request {
        val token = authManager.getValidToken(forceRefresh)
        return builder
            .header("Authorization", "Bearer $token")
            .build()
    }

    private suspend fun executeAuthorized(buildRequest: (Request.Builder) -> Request.Builder): Response {
        val firstReq = authorizedRequest(buildRequest(Request.Builder()), forceRefresh = false)
        val firstResp = OrchHttp.client.newCall(firstReq).await()
        if (firstResp.code != 401) {
            return firstResp
        }
        firstResp.close()
        val retryReq = authorizedRequest(buildRequest(Request.Builder()), forceRefresh = true)
        return OrchHttp.client.newCall(retryReq).await()
    }

    private suspend fun getJson(pathAndQuery: String): String = withContext(Dispatchers.IO) {
        val url = "$baseUrl$pathAndQuery"
        executeAuthorized { it.url(url).get() }.use { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            raw
        }
    }

    private suspend fun getJsonUrl(httpUrl: HttpUrl): String = withContext(Dispatchers.IO) {
        executeAuthorized { it.url(httpUrl).get() }.use { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            raw
        }
    }

    private suspend fun postJson(
        path: String,
        body: String,
        extraHeaders: Map<String, String> = emptyMap()
    ): Pair<Int, String> = withContext(Dispatchers.IO) {
        val media = "application/json; charset=utf-8".toMediaType()
        executeAuthorized { builder ->
            var b = builder.url("$baseUrl$path").post(body.toRequestBody(media))
            for ((k, v) in extraHeaders) b = b.header(k, v)
            b
        }.use { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
            resp.code to raw
        }
    }

    private suspend fun deletePath(path: String): Unit = withContext(Dispatchers.IO) {
        executeAuthorized { it.url("$baseUrl$path").delete() }.use { resp ->
            val raw = resp.body.string()
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
        }
    }

    suspend fun bootstrap(): BootstrapResponse =
        OrchJson.decodeFromString(getJson("/bootstrap"))

    suspend fun budget(): BudgetDto =
        OrchJson.decodeFromString(getJson("/budget"))

    suspend fun dictationStart(onEvent: (DictationEvent) -> Unit) {
        dictationCancel()
        val (_, rawTicket) = postJson("/transcribe/ticket", "{}")
        val ticket = OrchJson.decodeFromString<TranscribeTicketResponse>(rawTicket).ticket
        val wsUrl = "$baseUrl/transcribe/stream"
            .toHttpUrl()
            .newBuilder()
            .addQueryParameter("ticket", ticket)
            .build()

        val gen: Long
        synchronized(dictationLock) {
            dictationGen += 1
            gen = dictationGen
            dictationOpen = false
            dictationQueue.clear()
        }

        val req = Request.Builder().url(wsUrl).build()
        val ws = OrchHttp.streamingClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                synchronized(dictationLock) {
                    if (dictationGen != gen) {
                        webSocket.close(1000, null)
                        return
                    }
                    dictationOpen = true
                    while (true) {
                        val chunk = dictationQueue.poll() ?: break
                        webSocket.send(chunk.toByteString())
                    }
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
                runCatching { OrchJson.decodeFromString<DictationEvent>(text) }
                    .onSuccess { onEvent(it) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val active = synchronized(dictationLock) {
                    if (dictationGen != gen) return@synchronized false
                    dictationSocket = null
                    dictationOpen = false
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
                    true
                }
                if (active) onEvent(DictationEvent.Stopped)
            }
        })

        synchronized(dictationLock) {
            if (dictationGen == gen) dictationSocket = ws else ws.close(1000, null)
        }
    }

    fun dictationPushPcm(pcm16: ByteArray) {
        if (pcm16.isEmpty()) return
        synchronized(dictationLock) {
            val ws = dictationSocket ?: return
            if (dictationOpen) {
                ws.send(pcm16.toByteString())
            } else {
                dictationQueue.add(pcm16)
            }
        }
    }

    fun dictationStop() {
        synchronized(dictationLock) {
            dictationSocket?.send("""{"type":"stop"}""")
        }
    }

    fun dictationCancel() {
        synchronized(dictationLock) {
            dictationGen += 1
            dictationOpen = false
            dictationQueue.clear()
            dictationSocket?.close(1000, "cancelled")
            dictationSocket = null
        }
    }

    suspend fun uploadBlobFile(filePath: String, mimeType: String, name: String): BlobRef =
        withContext(Dispatchers.IO) {
            val file = File(filePath)
            val url = "$baseUrl/cloud/blobs".toHttpUrl().newBuilder()
                .addQueryParameter("name", name)
                .build()
            val body = file.asRequestBody(mimeType.toMediaType())
            executeAuthorized { it.url(url).post(body) }.use { resp ->
                val raw = resp.body.string()
                if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, raw)
                OrchJson.decodeFromString<BlobRef>(raw)
            }
        }

    suspend fun downloadBlobToFile(blobId: String, destPath: String): Long =
        withContext(Dispatchers.IO) {
            downloadUrlToFile("$baseUrl/cloud/blobs/$blobId".toHttpUrl(), destPath)
        }

    suspend fun connectorCatalog(): List<ConnectorCatalogEntry> =
        OrchJson.decodeFromString(getJson("/composio/catalog"))

    suspend fun connectorAccounts(): List<ConnectorAccountDto> =
        OrchJson.decodeFromString<ConnectorAccountsResponse>(getJson("/composio/accounts")).accounts

    suspend fun connectConnector(toolkit: String): String {
        val payload = OrchJson.encodeToString(ConnectorConnectRequest(toolkit = toolkit, platform = "mobile"))
        val (_, raw) = postJson("/composio/connect", payload)
        return OrchJson.decodeFromString<RedirectUrlResponse>(raw).redirectUrl
    }

    suspend fun disconnectConnector(toolkitOrAccountId: String) {
        deletePath("/composio/accounts/$toolkitOrAccountId")
    }

    suspend fun projects(): List<CloudProjectDto> =
        OrchJson.decodeFromString(getJson("/cloud/projects"))

    suspend fun createProject(name: String, path: String?, repoUrl: String?): CloudProjectDto {
        val payload = OrchJson.encodeToString(
            CreateProjectRequest(
                name = name,
                path = path?.takeIf { it.isNotBlank() },
                repoUrl = repoUrl?.takeIf { it.isNotBlank() }
            )
        )
        val (_, raw) = postJson("/cloud/projects", payload)
        return OrchJson.decodeFromString(raw)
    }

    suspend fun deleteProject(projectId: String) {
        deletePath("/cloud/projects/$projectId")
    }

    suspend fun warmProject(projectId: String) {
        runCatchingSuspend { postJson("/cloud/projects/$projectId/warm", "{}") }
    }

    suspend fun sessionsPage(
        workspace: String? = null,
        limit: Int = 50,
        cursor: String? = null
    ): SessionPageResponse {
        val url = "$baseUrl/cloud/sessions".toHttpUrl().newBuilder()
            .addQueryParameter("limit", limit.toString())
            .apply {
                if (!workspace.isNullOrBlank()) addQueryParameter("workspace", workspace)
                if (!cursor.isNullOrBlank()) addQueryParameter("cursor", cursor)
            }
            .build()
        return OrchJson.decodeFromString(getJsonUrl(url))
    }

    suspend fun deleteSession(sessionId: String) {
        deletePath("/cloud/sessions/$sessionId")
    }

    suspend fun cancelChat(sessionId: String) {
        postJson("/cloud/sessions/$sessionId/cancel", "{}")
    }

    suspend fun files(workspace: String, query: String, limit: Int): List<CloudFileEntry> {
        val url = "$baseUrl/cloud/files/list".toHttpUrl().newBuilder()
            .addQueryParameter("workspace", workspace)
            .addQueryParameter("limit", limit.toString())
            .apply { if (query.isNotBlank()) addQueryParameter("query", query) }
            .build()
        return OrchJson.decodeFromString<CloudFileListResponse>(getJsonUrl(url)).files
    }

    suspend fun fileTree(workspace: String, path: String): CloudDirListing {
        val url = "$baseUrl/cloud/files/tree".toHttpUrl().newBuilder()
            .addQueryParameter("workspace", workspace)
            .apply { if (path.isNotBlank()) addQueryParameter("path", path) }
            .build()
        return OrchJson.decodeFromString(getJsonUrl(url))
    }

    suspend fun fileText(workspace: String, path: String): CloudFileContent {
        val url = "$baseUrl/cloud/files/text".toHttpUrl().newBuilder()
            .addQueryParameter("workspace", workspace)
            .addQueryParameter("path", path)
            .build()
        return OrchJson.decodeFromString(getJsonUrl(url))
    }

    suspend fun fileBinaryToFile(workspace: String, path: String, destPath: String): Long =
        withContext(Dispatchers.IO) {
            val url = "$baseUrl/cloud/files/binary".toHttpUrl().newBuilder()
                .addQueryParameter("workspace", workspace)
                .addQueryParameter("path", path)
                .build()
            downloadUrlToFile(url, destPath)
        }

    fun startUserEvents(onEvent: (UserEvent) -> Unit) {
        stopUserEvents()
        userEventsJob = scope.launch {
            var lastId: String? = null
            var backoffMs = INITIAL_BACKOFF_MS
            while (isActive) {
                try {
                    val reqUrl = "$baseUrl/cloud/events".toHttpUrl()
                    streamSse(url = reqUrl, lastEventId = lastId) { id, data ->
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

    fun resetSession(newSessionId: String = ""): SessionPatch = reducer.reset(newSessionId)

    fun beginOptimisticTurn(
        sessionId: String,
        runId: String,
        text: String,
        attachments: List<AttachmentView>
    ): List<SessionPatch> = reducer.beginOptimisticTurn(sessionId, runId, text, attachments)

    fun abortOptimisticTurn(sessionId: String): List<SessionPatch> = reducer.abortOptimisticTurn(sessionId)

    suspend fun loadSession(sessionId: String, limit: Int): SessionPatch {
        val url = "$baseUrl/cloud/sessions/$sessionId/history".toHttpUrl().newBuilder()
            .addQueryParameter("limit", limit.toString())
            .build()
        val page = OrchJson.decodeFromString<SessionRecordPage>(getJsonUrl(url))
        return reducer.loadPage(sessionId, page)
    }

    suspend fun loadOlderHistory(sessionId: String, limit: Int): SessionPatch? {
        val earliest = reducer.earliestSeq() ?: return null
        val url = "$baseUrl/cloud/sessions/$sessionId/history".toHttpUrl().newBuilder()
            .addQueryParameter("limit", limit.toString())
            .addQueryParameter("before", earliest.toString())
            .build()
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
        val (_, rawResp) = postJson(
            path = "/cloud/sessions/$sessionId/turns",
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
                val url = "$baseUrl/cloud/sessions/$sessionId/stream".toHttpUrl().newBuilder()
                    .addQueryParameter("afterSeq", afterSeq.toString())
                    .build()

                var hitDone = false
                streamSse(url = url, lastEventId = lastEventId) { id, data ->
                    if (data.isBlank()) return@streamSse true

                    val event = OrchJson.decodeFromString<SessionStreamEvent>(data)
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
        fun buildReq(): Request {
            val req = Request.Builder()
                .url(url)
                .header("Accept", "text/event-stream")
                .header("Cache-Control", "no-cache")
            if (!lastEventId.isNullOrBlank()) req.header("Last-Event-ID", lastEventId)
            return req.get().build()
        }

        val firstToken = authManager.getValidToken(forceRefresh = false)
        var resp = OrchHttp.streamingClient.newCall(
            buildReq().newBuilder().header("Authorization", "Bearer $firstToken").build()
        ).await()

        if (resp.code == 401) {
            resp.close()
            val refreshed = authManager.getValidToken(forceRefresh = true)
            resp = OrchHttp.streamingClient.newCall(
                buildReq().newBuilder().header("Authorization", "Bearer $refreshed").build()
            ).await()
        }

        resp.use { r ->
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
                        if (!keepGoing) return@withContext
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
            if (dataBuf.isNotEmpty()) {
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
        val (_, rawTicket) = postJson("/cloud/terminal/ticket", "{}")
        val ticket = OrchJson.decodeFromString<TerminalTicketResponse>(rawTicket).ticket
        val wsUrl = "$baseUrl/cloud/terminal"
            .toHttpUrl()
            .newBuilder()
            .addQueryParameter("workspace", workspace)
            .addQueryParameter("cols", cols.toString())
            .addQueryParameter("rows", rows.toString())
            .addQueryParameter("ticket", ticket)
            .build()

        terminalClose(id)
        val req = Request.Builder().url(wsUrl).build()
        lateinit var handle: TerminalSocketHandle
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
        handle = TerminalSocketHandle(ws)
        terminalSockets[id] = handle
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
        runCatching { handle.ws.send("""{"type":"close"}""") }
        handle.ws.close(1000, "closed")
    }

    private suspend fun downloadUrlToFile(url: HttpUrl, destPath: String): Long {
        executeAuthorized { it.url(url).get() }.use { resp ->
            if (!resp.isSuccessful) throw OrchHttp.parseError(resp.code, resp.body.string())
            val outFile = File(destPath)
            outFile.parentFile?.mkdirs()
            var total = 0L
            resp.body.byteStream().use { input ->
                FileOutputStream(outFile).use { output ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        output.write(buf, 0, n)
                        total += n
                    }
                }
            }
            return total
        }
    }

    private companion object {
        const val INITIAL_BACKOFF_MS = 300L
        const val MAX_BACKOFF_MS = 4_000L
        const val MAX_STREAM_RETRIES = 6
    }
}
