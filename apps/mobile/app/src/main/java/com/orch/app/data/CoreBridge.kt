package com.orch.app.data

import com.orch.app.BuildConfig
import com.orch.app.data.OrchHttp.await
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Call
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
import org.json.JSONArray
import org.json.JSONObject
import uniffi.orch_client_core.SyncSessionReducer
import uniffi.orch_protocol.AttachmentView
import uniffi.orch_protocol.BlobRef
import uniffi.orch_protocol.BootstrapResponse
import uniffi.orch_protocol.BudgetDto
import uniffi.orch_protocol.ClientLimits
import uniffi.orch_protocol.CloudDirListing
import uniffi.orch_protocol.CloudFileContent
import uniffi.orch_protocol.CloudFileEntry
import uniffi.orch_protocol.CloudProjectDto
import uniffi.orch_protocol.CloudTreeEntry
import uniffi.orch_protocol.ConnectorAccountDto
import uniffi.orch_protocol.ConnectorCatalogEntry
import uniffi.orch_protocol.DictationEvent
import uniffi.orch_protocol.ModelInfo
import uniffi.orch_protocol.SessionPageResponse
import uniffi.orch_protocol.SessionPatch
import uniffi.orch_protocol.SessionSummary
import uniffi.orch_protocol.UserEvent
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue

class CoreBridge(
    private val authManager: AuthManager
) {
    private val baseUrl = BuildConfig.GCP_FUNCTIONS_URL.trimEnd('/')
    private val reducer = SyncSessionReducer()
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

    private suspend fun getJsonUrl(httpUrl: okhttp3.HttpUrl): String = withContext(Dispatchers.IO) {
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

    suspend fun bootstrap(): BootstrapResponse {
        val root = JSONObject(getJson("/bootstrap"))
        val modelsArr = root.getJSONArray("models")
        val models = buildList(modelsArr.length()) {
            for (i in 0 until modelsArr.length()) {
                val m = modelsArr.getJSONObject(i)
                add(
                    ModelInfo(
                        id = m.getString("id"),
                        name = m.getString("name"),
                        provider = m.getString("provider"),
                        contextWindow = m.getLong("contextWindow").toULong(),
                        maxTokens = m.getLong("maxTokens").toULong(),
                        capabilities = m.optJSONArray("capabilities").toStringList(),
                        badge = m.optString("badge").takeIf { !m.isNull("badge") && it.isNotBlank() },
                        thinkingEfforts = m.optJSONArray("thinkingEfforts").toStringList()
                    )
                )
            }
        }
        val lim = root.getJSONObject("limits")
        val limits = ClientLimits(
            maxAttachmentTotalBytes = lim.getLong("maxAttachmentTotalBytes").toULong(),
            maxAttachmentFileBytes = lim.getLong("maxAttachmentFileBytes").toULong(),
            imageExtensions = lim.optJSONArray("imageExtensions").toStringList(),
            documentExtensions = lim.optJSONArray("documentExtensions").toStringList()
        )
        val budget = parseBudget(root.getJSONObject("budget"))
        val projects = parseProjects(root.getJSONArray("projects"))
        return BootstrapResponse(
            models = models,
            limits = limits,
            budget = budget,
            projects = projects
        )
    }

    suspend fun budget(): BudgetDto = parseBudget(JSONObject(getJson("/budget")))

    suspend fun dictationStart(language: String, onEvent: (DictationEvent) -> Unit) {
        dictationCancel()
        val (_, rawTicket) = postJson("/transcribe/ticket", "{}")
        val ticket = JSONObject(rawTicket).getString("ticket")
        val wsUrl = "$baseUrl/transcribe/stream"
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
            .toHttpUrl()
            .newBuilder()
            .addQueryParameter("ticket", ticket)
            .addQueryParameter("language", language)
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
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (synchronized(dictationLock) { dictationGen != gen }) return
                runCatching { parseDictationEvent(JSONObject(text)) }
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
                val b = JSONObject(raw)
                BlobRef(
                    blobId = b.getString("blobId"),
                    sha256 = b.getString("sha256"),
                    mimeType = b.getString("mimeType"),
                    sizeBytes = b.getLong("sizeBytes").toULong(),
                    name = b.getString("name"),
                    width = b.optIntOrNull("width")?.toUInt(),
                    height = b.optIntOrNull("height")?.toUInt()
                )
            }
        }

    suspend fun downloadBlobToFile(blobId: String, destPath: String): Long =
        withContext(Dispatchers.IO) {
            downloadUrlToFile("$baseUrl/cloud/blobs/$blobId".toHttpUrl(), destPath)
        }

    suspend fun connectorCatalog(): List<ConnectorCatalogEntry> {
        val arr = JSONArray(getJson("/composio/catalog"))
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val c = arr.getJSONObject(i)
                add(
                    ConnectorCatalogEntry(
                        id = c.getString("id"),
                        name = c.getString("name"),
                        description = c.getString("description"),
                        category = c.getString("category"),
                        iconUrl = c.optString("iconUrl").takeIf { !c.isNull("iconUrl") && it.isNotBlank() },
                        toolCount = c.optInt("toolCount", 0).toUInt()
                    )
                )
            }
        }
    }

    suspend fun connectorAccounts(): List<ConnectorAccountDto> {
        val root = JSONObject(getJson("/composio/accounts"))
        val arr = root.getJSONArray("accounts")
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val a = arr.getJSONObject(i)
                add(
                    ConnectorAccountDto(
                        id = a.getString("id"),
                        toolkit = a.getString("toolkit"),
                        status = a.optString("status", "")
                    )
                )
            }
        }
    }

    suspend fun connectConnector(toolkit: String): String {
        val payload = JSONObject()
            .put("toolkit", toolkit)
            .put("platform", "mobile")
            .toString()
        val (_, raw) = postJson("/composio/connect", payload)
        return JSONObject(raw).getString("redirectUrl")
    }

    suspend fun disconnectConnector(toolkitOrAccountId: String) {
        deletePath("/composio/accounts/$toolkitOrAccountId")
    }

    suspend fun projects(): List<CloudProjectDto> =
        parseProjects(JSONArray(getJson("/cloud/projects")))

    suspend fun createProject(name: String, path: String?, repoUrl: String?): CloudProjectDto {
        val payload = JSONObject().put("name", name)
        if (!path.isNullOrBlank()) payload.put("path", path) else payload.put("path", JSONObject.NULL)
        if (!repoUrl.isNullOrBlank()) payload.put("repoUrl", repoUrl) else payload.put("repoUrl", JSONObject.NULL)
        val (_, raw) = postJson("/cloud/projects", payload.toString())
        return parseProject(JSONObject(raw))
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
        val root = JSONObject(getJsonUrl(url))
        val itemsArr = root.getJSONArray("items")
        val items = buildList(itemsArr.length()) {
            for (i in 0 until itemsArr.length()) {
                val s = itemsArr.getJSONObject(i)
                add(
                    SessionSummary(
                        id = s.getString("id"),
                        title = s.optString("title").takeIf { !s.isNull("title") && it.isNotBlank() },
                        workspacePath = s.optString("workspacePath").takeIf { !s.isNull("workspacePath") && it.isNotBlank() },
                        updatedAt = s.getLong("updatedAt"),
                        contextTokens = s.getLong("contextTokens"),
                        inputTokens = s.getLong("inputTokens"),
                        outputTokens = s.getLong("outputTokens"),
                        cachedTokens = s.getLong("cachedTokens"),
                        reasoningTokens = s.getLong("reasoningTokens"),
                        running = s.optBoolean("running", false)
                    )
                )
            }
        }
        val nextCursor = root.optString("nextCursor").takeIf { !root.isNull("nextCursor") && it.isNotBlank() }
        return SessionPageResponse(items = items, nextCursor = nextCursor)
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
        val arr = JSONObject(getJsonUrl(url)).getJSONArray("files")
        return buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val f = arr.getJSONObject(i)
                add(CloudFileEntry(path = f.getString("path"), name = f.getString("name")))
            }
        }
    }

    suspend fun fileTree(workspace: String, path: String): CloudDirListing {
        val url = "$baseUrl/cloud/files/tree".toHttpUrl().newBuilder()
            .addQueryParameter("workspace", workspace)
            .apply { if (path.isNotBlank()) addQueryParameter("path", path) }
            .build()
        val root = JSONObject(getJsonUrl(url))
        val arr = root.getJSONArray("entries")
        val entries = buildList(arr.length()) {
            for (i in 0 until arr.length()) {
                val e = arr.getJSONObject(i)
                add(
                    CloudTreeEntry(
                        name = e.getString("name"),
                        path = e.getString("path"),
                        isDir = e.getBoolean("isDir")
                    )
                )
            }
        }
        return CloudDirListing(entries = entries, truncated = root.optBoolean("truncated", false))
    }

    suspend fun fileText(workspace: String, path: String): CloudFileContent {
        val url = "$baseUrl/cloud/files/text".toHttpUrl().newBuilder()
            .addQueryParameter("workspace", workspace)
            .addQueryParameter("path", path)
            .build()
        val root = JSONObject(getJsonUrl(url))
        return CloudFileContent(
            path = root.getString("path"),
            content = root.getString("content"),
            truncated = root.optBoolean("truncated", false)
        )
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
                        runCatching { parseUserEvent(JSONObject(data)) }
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

    fun resetSession(): SessionPatch = reducer.reset()

    fun beginOptimisticTurn(
        runId: String,
        text: String,
        attachments: List<AttachmentView>
    ): List<SessionPatch> = reducer.beginOptimisticTurn(runId, text, attachments)

    fun abortOptimisticTurn(): List<SessionPatch> = reducer.abortOptimisticTurn()

    suspend fun loadSession(sessionId: String, limit: Int): SessionPatch {
        val url = "$baseUrl/cloud/sessions/$sessionId/history".toHttpUrl().newBuilder()
            .addQueryParameter("limit", limit.toString())
            .build()
        val raw = getJsonUrl(url)
        return reducer.loadPageJson(sessionId, raw)
    }

    suspend fun loadOlderHistory(sessionId: String, limit: Int): SessionPatch? {
        val earliest = reducer.earliestSeq() ?: return null
        val url = "$baseUrl/cloud/sessions/$sessionId/history".toHttpUrl().newBuilder()
            .addQueryParameter("limit", limit.toString())
            .addQueryParameter("before", earliest.toString())
            .build()
        val raw = getJsonUrl(url)
        return reducer.prependPageJson(raw)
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
        val attArr = JSONArray().apply {
            for (a in attachments) {
                put(
                    JSONObject()
                        .put("blobId", a.blobId)
                        .put("sha256", a.sha256)
                        .put("mimeType", a.mimeType)
                        .put("sizeBytes", a.sizeBytes.toLong())
                        .put("name", a.name)
                        .apply {
                            if (a.width != null) put("width", a.width.toLong())
                            if (a.height != null) put("height", a.height.toLong())
                        }
                )
            }
        }
        val body = JSONObject()
            .put("prompt", prompt)
            .put("model", model)
            .put("workspace", workspace)
            .put("attachments", attArr)
            .put("thinkingEffort", thinkingEffort)
            .put("platform", "mobile")
            .toString()

        val (_, rawResp) = postJson(
            path = "/cloud/sessions/$sessionId/turns",
            body = body,
            extraHeaders = mapOf("Idempotency-Key" to idempotencyKey)
        )
        val accepted = JSONObject(rawResp)
        val afterSeq = accepted.optLong("baseSeq", reducer.lastSeq())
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
                    if (id != null) {
                        lastEventId = id
                        id.toLongOrNull()?.let { if (it > afterSeq) afterSeq = it }
                    }
                    if (data.isBlank()) return@streamSse true
                    backoffMs = INITIAL_BACKOFF_MS
                    retries = 0

                    val obj = JSONObject(data)
                    val type = obj.optString("type")
                    if (type == "heartbeat") return@streamSse true

                    val outcome = reducer.applyStreamEventJson(data)
                    for (patch in outcome.patches) onPatch(patch)

                    if (outcome.needsResync) {
                        val reloaded = loadSession(sessionId, limit = 120)
                        onPatch(reloaded)
                        afterSeq = reducer.lastSeq()
                        return@streamSse false
                    }
                    if (type == "done") {
                        hitDone = true
                        return@streamSse false
                    }
                    true
                }

                for (p in reducer.flushPending()) onPatch(p)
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
                if (retries >= MAX_STREAM_RETRIES) {
                    onError(e.message)
                    return
                }
            } catch (e: Throwable) {
                retries += 1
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
        url: okhttp3.HttpUrl,
        lastEventId: String?,
        onEvent: suspend (id: String?, data: String) -> Boolean
    ) = withContext(Dispatchers.IO) {
        fun buildReq(forceRefresh: Boolean): Request {
            val req = Request.Builder()
                .url(url)
                .header("Accept", "text/event-stream")
                .header("Cache-Control", "no-cache")
            if (!lastEventId.isNullOrBlank()) req.header("Last-Event-ID", lastEventId)
            return req.get().build()
        }

        val firstToken = authManager.getValidToken(forceRefresh = false)
        var resp = OrchHttp.streamingClient.newCall(
            buildReq(false).newBuilder().header("Authorization", "Bearer $firstToken").build()
        ).await()

        if (resp.code == 401) {
            resp.close()
            val refreshed = authManager.getValidToken(forceRefresh = true)
            resp = OrchHttp.streamingClient.newCall(
                buildReq(true).newBuilder().header("Authorization", "Bearer $refreshed").build()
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
        val ticket = JSONObject(rawTicket).getString("ticket")
        val wsUrl = "$baseUrl/cloud/terminal"
            .replaceFirst("https://", "wss://")
            .replaceFirst("http://", "ws://")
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
                onOpen()
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                onData(bytes.toByteArray())
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val type = runCatching { JSONObject(text).optString("type") }.getOrNull()
                if (type == "exit") {
                    terminalSockets.remove(id, handle)
                    onExit()
                }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                terminalSockets.remove(id, handle)
                if (!handle.closedByClient) {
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
        val msg = JSONObject()
            .put("type", "resize")
            .put("cols", cols)
            .put("rows", rows)
            .toString()
        terminalSockets[id]?.ws?.send(msg)
    }

    fun terminalClose(id: String) {
        val handle = terminalSockets.remove(id) ?: return
        handle.closedByClient = true
        runCatching { handle.ws.send("""{"type":"close"}""") }
        handle.ws.close(1000, "closed")
    }

    private suspend fun downloadUrlToFile(url: okhttp3.HttpUrl, destPath: String): Long {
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

    private fun parseBudget(b: JSONObject): BudgetDto = BudgetDto(
        costUsd = b.getDouble("costUsd"),
        limitUsd = b.getDouble("limitUsd"),
        remaining = b.getDouble("remaining"),
        period = b.getString("period"),
        resetsOn = b.getString("resetsOn"),
        allowed = b.getBoolean("allowed")
    )

    private fun parseProjects(arr: JSONArray): List<CloudProjectDto> = buildList(arr.length()) {
        for (i in 0 until arr.length()) add(parseProject(arr.getJSONObject(i)))
    }

    private fun parseProject(p: JSONObject): CloudProjectDto = CloudProjectDto(
        id = p.getString("id"),
        name = p.getString("name"),
        workspace = p.getString("workspace"),
        repoDir = p.getString("repoDir"),
        repoUrl = p.optString("repoUrl", ""),
        updatedAt = p.getLong("updatedAt")
    )

    private fun parseDictationEvent(obj: JSONObject): DictationEvent = when (obj.getString("type")) {
        "partial" -> DictationEvent.Partial(obj.getString("text"))
        "final" -> DictationEvent.Final(obj.getString("text"))
        "stopped" -> DictationEvent.Stopped
        "error" -> DictationEvent.Error(obj.optString("message", "Dictation error"))
        else -> throw IllegalArgumentException("Unknown dictation event")
    }

    private fun parseUserEvent(obj: JSONObject): UserEvent = when (obj.getString("type")) {
        "sessionChanged" -> UserEvent.SessionChanged(
            seq = obj.getLong("seq").toULong(),
            sessionId = obj.getString("sessionId"),
            workspace = obj.getString("workspace"),
            running = obj.getBoolean("running"),
            title = obj.optString("title").takeIf { !obj.isNull("title") && it.isNotBlank() },
            lastSeq = obj.getLong("lastSeq"),
            updatedAt = obj.getLong("updatedAt")
        )
        "sessionDeleted" -> UserEvent.SessionDeleted(
            seq = obj.getLong("seq").toULong(),
            sessionId = obj.getString("sessionId"),
            workspace = obj.getString("workspace")
        )
        "projectsChanged" -> UserEvent.ProjectsChanged(seq = obj.getLong("seq").toULong())
        "budgetChanged" -> UserEvent.BudgetChanged(seq = obj.getLong("seq").toULong())
        "resyncRequired" -> UserEvent.ResyncRequired(
            seq = obj.getLong("seq").toULong(),
            reason = obj.getString("reason")
        )
        else -> UserEvent.Heartbeat
    }

    private fun JSONArray?.toStringList(): List<String> {
        if (this == null) return emptyList()
        return buildList(length()) {
            for (i in 0 until length()) add(getString(i))
        }
    }

    private fun JSONObject.optIntOrNull(key: String): Int? =
        if (has(key) && !isNull(key)) optInt(key) else null

    private companion object {
        const val INITIAL_BACKOFF_MS = 300L
        const val MAX_BACKOFF_MS = 4_000L
        const val MAX_STREAM_RETRIES = 6
    }
}
