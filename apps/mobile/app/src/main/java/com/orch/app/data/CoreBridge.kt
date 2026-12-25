package com.orch.app.data

import com.orch.app.protocol.DictationEvent
import com.orch.app.protocol.Interaction
import com.orch.app.protocol.OkHttpWebSocketSession
import com.orch.app.protocol.OrchApiException
import com.orch.app.protocol.OrchJson
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.OrchNetwork.awaitResponse
import com.orch.app.protocol.TerminalClientFrame
import com.orch.app.protocol.TerminalServerFrame
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.WsFrame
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
import com.orch.app.protocol.model.TranscribeTokenResponse
import com.orch.app.protocol.model.UpdateThreadRequest
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.protocol.runCatchingSuspend
import io.sentry.Breadcrumb
import io.sentry.Sentry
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
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.serializer
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.random.Random

private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
private val EMPTY_BODY = ByteArray(0).toRequestBody(null, 0, 0)

private fun JsonObject.str(key: String): String? =
    (this[key] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.bool(key: String): Boolean? =
    (this[key] as? JsonPrimitive)?.booleanOrNull

class OrchRemoteApi(
    private val http: OkHttpClient = OrchNetwork.okHttp,
    private val streamHttp: OkHttpClient = OrchNetwork.streamOkHttp,
    private val tokenLoader: (suspend (forceRefresh: Boolean) -> String)? = null,
    private val baseUrlProvider: () -> String = { OrchNetwork.cloudApiBaseUrl },
) {
    private val cleanBaseUrl: String get() = baseUrlProvider().trimEnd('/')

    private fun encodePathSegment(segment: String): String =
        URLEncoder.encode(segment, "UTF-8").replace("+", "%20")

    private fun requiresAuth(url: HttpUrl): Boolean {
        if (tokenLoader == null) return false
        val base = cleanBaseUrl.toHttpUrl()
        if (url.scheme != base.scheme || url.host != base.host || url.port != base.port) {
            return false
        }
        val path = url.encodedPath
        return path != "/health" &&
            path != "/v1/auth/exchange" &&
            path != "/v1/auth/logout" &&
            path != "/v1/auth/abandon"
    }

    private suspend fun executeAuthed(
        client: OkHttpClient = http,
        buildUrl: () -> HttpUrl,
        configure: Request.Builder.(HttpUrl) -> Unit,
    ): Response {
        val url = buildUrl()
        val needsAuth = requiresAuth(url)

        suspend fun send(forceRefresh: Boolean): Response {
            val builder = Request.Builder().url(url)
            builder.configure(url)
            if (needsAuth) {
                val token = tokenLoader!!.invoke(forceRefresh)
                builder.header("Authorization", "Bearer $token")
            }
            return client.newCall(builder.build()).awaitResponse()
        }

        val first = send(false)
        if (first.code == 401 && needsAuth) {
            first.close()
            return send(true)
        }
        return first
    }

    private fun toApiErrorResponse(resp: Response): OrchApiException {
        val raw = runCatching {
            val source = resp.body.source()
            source.request(MAX_ERROR_BODY_BYTES + 1L)
            val take = minOf(source.buffer.size, MAX_ERROR_BODY_BYTES)
            source.buffer.snapshot(take.toInt()).utf8()
        }.getOrDefault("")
        val parsed = runCatching { OrchJson.decodeFromString(ApiError.serializer(), raw) }.getOrNull()
        val isHtml = raw.trimStart().startsWith("<", ignoreCase = true) ||
            resp.header("Content-Type")?.contains("text/html", ignoreCase = true) == true
        return OrchApiException(
            statusCode = resp.code,
            code = parsed?.code ?: "HTTP_${resp.code}",
            message = parsed?.error ?: if (isHtml) "HTTP ${resp.code}" else raw.trim().ifBlank { "HTTP ${resp.code}" },
        )
    }

    private suspend inline fun <reified T : Any> requestJson(
        method: String,
        path: String,
        noinline query: (HttpUrl.Builder.() -> Unit)? = null,
        bodyJson: String? = null,
    ): T = withContext(Dispatchers.IO) {
        val resp = executeAuthed(
            buildUrl = {
                val builder = "$cleanBaseUrl$path".toHttpUrl().newBuilder()
                query?.invoke(builder)
                builder.build()
            },
            configure = {
                val reqBody: RequestBody? = when {
                    bodyJson != null -> bodyJson.toRequestBody(JSON_MEDIA_TYPE)
                    method == "POST" || method == "PATCH" || method == "PUT" -> EMPTY_BODY
                    else -> null
                }
                method(method, reqBody)
            },
        )
        resp.use {
            if (!it.isSuccessful) throw toApiErrorResponse(it)
            val text = it.body.string()
            OrchJson.decodeFromString(OrchJson.serializersModule.serializer<T>(), text)
        }
    }

    private suspend fun requestUnit(
        method: String,
        path: String,
        bodyJson: String? = null,
    ) {
        withContext(Dispatchers.IO) {
            val resp = executeAuthed(
                buildUrl = { "$cleanBaseUrl$path".toHttpUrl() },
                configure = {
                    val reqBody: RequestBody? = when {
                        bodyJson != null -> bodyJson.toRequestBody(JSON_MEDIA_TYPE)
                        method == "POST" || method == "PATCH" || method == "PUT" -> EMPTY_BODY
                        else -> null
                    }
                    method(method, reqBody)
                },
            )
            resp.use {
                if (!it.isSuccessful) throw toApiErrorResponse(it)
            }
        }
    }

    suspend fun exchangeAuth(req: AuthExchangeRequest): AuthExchangeResponse =
        requestJson(
            method = "POST",
            path = "/v1/auth/exchange",
            bodyJson = OrchJson.encodeToString(AuthExchangeRequest.serializer(), req),
        )

    suspend fun authMe(): AuthUser =
        requestJson(method = "GET", path = "/v1/auth/me")

    suspend fun bootstrap(): BootstrapResponse =
        requestJson(method = "GET", path = "/v1/bootstrap")

    suspend fun budget(): BudgetStatus =
        requestJson(method = "GET", path = "/v1/budget")

    suspend fun listWorkspaces(): List<WorkspaceRef> =
        requestJson(method = "GET", path = "/v1/workspaces")

    suspend fun registerWorkspace(req: RegisterWorkspaceRequest): WorkspaceRef =
        requestJson(
            method = "POST",
            path = "/v1/workspaces",
            bodyJson = OrchJson.encodeToString(RegisterWorkspaceRequest.serializer(), req),
        )

    suspend fun warmWorkspace(workspaceUri: String) {
        requestUnit(
            method = "POST",
            path = "/v1/workspaces/warm",
            bodyJson = buildJsonObject { put("workspaceUri", workspaceUri) }.toString(),
        )
    }

    suspend fun deleteWorkspace(workspaceUri: String): OkResponse =
        requestJson(
            method = "DELETE",
            path = "/v1/workspaces",
            query = { addQueryParameter("workspaceUri", workspaceUri) },
        )

    suspend fun listThreads(): List<ThreadSummary> =
        requestJson(method = "GET", path = "/v1/threads")

    suspend fun createThread(req: CreateThreadRequest): ThreadSummary =
        requestJson(
            method = "POST",
            path = "/v1/threads",
            bodyJson = OrchJson.encodeToString(CreateThreadRequest.serializer(), req),
        )

    suspend fun getThread(id: String): ThreadSnapshotResponse =
        requestJson(method = "GET", path = "/v1/threads/${encodePathSegment(id)}")

    suspend fun updateThread(id: String, req: UpdateThreadRequest): ThreadSummary =
        requestJson(
            method = "PATCH",
            path = "/v1/threads/${encodePathSegment(id)}",
            bodyJson = OrchJson.encodeToString(UpdateThreadRequest.serializer(), req),
        )

    suspend fun deleteThread(id: String): OkResponse =
        requestJson(method = "DELETE", path = "/v1/threads/${encodePathSegment(id)}")

    suspend fun startRun(threadId: String, req: SendPromptRequest): StartRunResponse =
        requestJson(
            method = "POST",
            path = "/v1/threads/${encodePathSegment(threadId)}/runs",
            bodyJson = OrchJson.encodeToString(SendPromptRequest.serializer(), req),
        )

    suspend fun steerRun(threadId: String, req: SteerRunRequest): OkResponse =
        requestJson(
            method = "POST",
            path = "/v1/threads/${encodePathSegment(threadId)}/steer",
            bodyJson = OrchJson.encodeToString(SteerRunRequest.serializer(), req),
        )

    suspend fun cancelRun(runId: String): OkResponse =
        requestJson(method = "POST", path = "/v1/runs/${encodePathSegment(runId)}/cancel")

    suspend fun respondInteraction(interactionId: String, req: RespondInteractionRequest): Interaction =
        requestJson(
            method = "POST",
            path = "/v1/interactions/${encodePathSegment(interactionId)}/respond",
            bodyJson = OrchJson.encodeToString(RespondInteractionRequest.serializer(), req),
        )

    suspend fun respondInteractionAction(interactionId: String, body: JsonObject) {
        requestUnit(
            method = "POST",
            path = "/v1/interactions/${encodePathSegment(interactionId)}/respond",
            bodyJson = body.toString(),
        )
    }

    suspend fun registerPush(req: PushRegisterRequest): OkResponse =
        requestJson(
            method = "POST",
            path = "/v1/push/register",
            bodyJson = OrchJson.encodeToString(PushRegisterRequest.serializer(), req),
        )

    suspend fun composioToolkits(): ComposioToolkitsResponse =
        requestJson(method = "GET", path = "/v1/gateway/composio/toolkits")

    suspend fun composioConnect(req: ComposioConnectRequest): ComposioConnectResponse =
        requestJson(
            method = "POST",
            path = "/v1/gateway/composio/connect",
            bodyJson = OrchJson.encodeToString(ComposioConnectRequest.serializer(), req),
        )

    suspend fun composioDisconnect(id: String) {
        requestUnit(
            method = "DELETE",
            path = "/v1/gateway/composio/connections/${encodePathSegment(id)}",
        )
    }

    suspend fun listFiles(workspaceUri: String, dir: String? = null): FileListResponse =
        requestJson(
            method = "GET",
            path = "/v1/files",
            query = {
                addQueryParameter("workspaceUri", workspaceUri)
                if (dir != null) addQueryParameter("dir", dir)
            },
        )

    suspend fun searchFiles(workspaceUri: String, query: String): FileSearchResponse =
        requestJson(
            method = "GET",
            path = "/v1/files/search",
            query = {
                addQueryParameter("workspaceUri", workspaceUri)
                addQueryParameter("query", query)
            },
        )

    suspend fun readFileContent(workspaceUri: String, path: String): FileContentResponse =
        requestJson(
            method = "GET",
            path = "/v1/files/content",
            query = {
                addQueryParameter("workspaceUri", workspaceUri)
                addQueryParameter("path", path)
            },
        )

    suspend fun createTranscribeToken(): TranscribeTokenResponse =
        requestJson(method = "POST", path = "/v1/gateway/transcribe/token")

    suspend fun downloadFile(workspaceUri: String, path: String, destFile: File) {
        withContext(Dispatchers.IO) {
            val resp = executeAuthed(
                client = streamHttp,
                buildUrl = {
                    "$cleanBaseUrl/v1/files/content".toHttpUrl().newBuilder()
                        .addQueryParameter("workspaceUri", workspaceUri)
                        .addQueryParameter("path", path)
                        .addQueryParameter("raw", "true")
                        .build()
                },
                configure = { get() },
            )
            resp.use {
                if (!it.isSuccessful) throw toApiErrorResponse(it)
                it.body.byteStream().use { input ->
                    destFile.outputStream().use { output ->
                        input.copyTo(output)
                    }
                }
            }
        }
    }

    private fun <T> streamSse(
        serializer: KSerializer<T>,
        path: String,
        lastEventId: String?,
    ): Flow<T> = flow {
        val url = "$cleanBaseUrl$path".toHttpUrl()
        val needsAuth = requiresAuth(url)

        suspend fun openCall(forceRefresh: Boolean): Pair<okhttp3.Call, Response> {
            val builder = Request.Builder().url(url).get().header("Accept", "text/event-stream")
            if (!lastEventId.isNullOrBlank()) {
                builder.header("Last-Event-ID", lastEventId)
            }
            if (needsAuth) {
                builder.header("Authorization", "Bearer ${tokenLoader!!.invoke(forceRefresh)}")
            }
            val call = streamHttp.newCall(builder.build())
            return call to call.awaitResponse()
        }

        var pair = openCall(false)
        if (pair.second.code == 401 && needsAuth) {
            pair.second.close()
            pair = openCall(true)
        }
        val (activeCall, resp) = pair
        val cancelHandle = currentCoroutineContext()[Job]?.invokeOnCompletion { cause ->
            if (cause is CancellationException) activeCall.cancel()
        }
        try {
            resp.use { response ->
                if (!response.isSuccessful) throw toApiErrorResponse(response)
                val source = response.body.source()
                var eventName = ""
                val dataBuf = StringBuilder()

                suspend fun dispatchEvent() {
                    if (dataBuf.isEmpty()) {
                        eventName = ""
                        return
                    }
                    val data = dataBuf.toString()
                    val ev = eventName
                    dataBuf.setLength(0)
                    eventName = ""
                    if (data.isBlank() || data == "heartbeat" || ev == "heartbeat") return
                    if (ev == "error") {
                        val parsedErr = runCatching {
                            OrchJson.decodeFromString(ApiError.serializer(), data)
                        }.getOrNull()
                        throw OrchApiException(
                            statusCode = 500,
                            code = parsedErr?.code ?: "STREAM_ERROR",
                            message = parsedErr?.error ?: data,
                        )
                    }
                    try {
                        emit(OrchJson.decodeFromString(serializer, data))
                    } catch (e: SerializationException) {
                        throw OrchApiException(0, "PROTOCOL_ERROR", "Malformed SSE frame: ${e.message}")
                    }
                }

                while (currentCoroutineContext().isActive) {
                    val line = source.readUtf8Line() ?: break
                    when {
                        line.isEmpty() -> dispatchEvent()
                        line.startsWith(":") -> Unit
                        line.startsWith("event:") -> eventName = line.substring(6).trim()
                        line.startsWith("data:") -> {
                            if (dataBuf.isNotEmpty()) dataBuf.append('\n')
                            dataBuf.append(line.substring(5).trimStart())
                        }
                    }
                }
            }
        } finally {
            cancelHandle?.dispose()
        }
    }.flowOn(Dispatchers.IO)

    fun streamUserEvents(lastEventId: String? = null): Flow<UserEvent> =
        streamSse(UserEvent.serializer(), "/v1/events", lastEventId)

    suspend fun openAssemblyAiSession(token: String): OkHttpWebSocketSession {
        val url = "https://streaming.assemblyai.com/v3/ws".toHttpUrl().newBuilder()
            .addQueryParameter("sample_rate", "16000")
            .addQueryParameter("format_turns", "true")
            .addQueryParameter("token", token)
            .build()
        return OrchNetwork.openWebSocket(streamHttp, Request.Builder().url(url).build())
    }

    suspend fun openTerminalSession(
        workspaceUri: String,
        cols: Int,
        rows: Int,
    ): OkHttpWebSocketSession {
        val url = "$cleanBaseUrl/v1/terminal/ws".toHttpUrl().newBuilder()
            .addQueryParameter("workspaceUri", workspaceUri)
            .addQueryParameter("cols", cols.toString())
            .addQueryParameter("rows", rows.toString())
            .build()
        val loader = tokenLoader
        suspend fun connect(forceRefresh: Boolean): OkHttpWebSocketSession {
            val builder = Request.Builder().url(url)
            if (loader != null) {
                builder.header("Authorization", "Bearer ${loader(forceRefresh)}")
            }
            return OrchNetwork.openWebSocket(streamHttp, builder.build())
        }
        return try {
            connect(false)
        } catch (err: OrchApiException) {
            if (err.statusCode == 401 && loader != null) {
                connect(true)
            } else {
                throw err
            }
        }
    }
}

class CoreBridge(val authManager: AuthManager) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val api: OrchRemoteApi get() = authManager.api

    private data class TerminalConnection(
        val session: OkHttpWebSocketSession,
        val outgoing: Channel<WsFrame>,
        val readJob: Job,
        val writeJob: Job,
    )

    private data class FileIndexEntry(
        val entries: List<DirEntry>,
        val truncated: Boolean,
        val cachedAtMs: Long,
    )

    private val eventsLock = Any()
    @Volatile
    private var userEventJob: Job? = null
    @Volatile
    private var lastEventId: String? = null
    @Volatile
    private var eventsActive = false
    private val userEventChannel = Channel<UserEvent>(capacity = 512)
    val userEvents: Flow<UserEvent> = userEventChannel.receiveAsFlow()

    private val dictationLock = Any()
    private var dictationGen = 0L
    private var dictationSession: OkHttpWebSocketSession? = null
    private var dictationOut: Channel<WsFrame>? = null
    private var dictationReadJob: Job? = null
    private var dictationWriteJob: Job? = null

    private val terminalLock = Any()
    private val terminalPending = HashMap<String, AtomicBoolean>()
    private val terminalConnections = ConcurrentHashMap<String, TerminalConnection>()

    private val fileCacheLock = Any()
    private val fileIndexCache = LinkedHashMap<String, FileIndexEntry>(MAX_CACHED_FILE_INDEXES, 0.75f, true)
    private val fileCacheEpochs = HashMap<String, Long>()

    @Volatile
    private var shutdownStarted = false

    private fun closeAllTerminals() {
        val ids = synchronized(terminalLock) {
            (terminalPending.keys + terminalConnections.keys).toList()
        }
        ids.forEach(::terminalClose)
    }

    init {
        authManager.setOnSessionResetListener(this) {
            setEventsActive(false)
            lastEventId = null
            dictationCancel()
            closeAllTerminals()
            synchronized(fileCacheLock) {
                fileIndexCache.clear()
                fileCacheEpochs.clear()
            }
        }
    }

    fun hasLastEventId(): Boolean = !lastEventId.isNullOrBlank()

    fun clearLastEventId() {
        lastEventId = null
    }

    fun currentUserId(): String? = authManager.user.value?.id

    fun invalidateFileCache(workspace: String) {
        val key = normalizeWorkspacePath(workspace)
        synchronized(fileCacheLock) {
            fileCacheEpochs[key] = (fileCacheEpochs[key] ?: 0L) + 1L
            fileIndexCache.remove(key)
        }
    }

    private fun putFileIndexEntryLocked(key: String, entry: FileIndexEntry) {
        fileIndexCache[key] = entry
        while (fileIndexCache.size > MAX_CACHED_FILE_INDEXES) {
            val eldest = fileIndexCache.entries.iterator().next().key
            fileIndexCache.remove(eldest)
        }
    }

    private suspend fun getWorkspaceFileIndex(workspace: String): FileIndexEntry {
        val key = normalizeWorkspacePath(workspace)
        val now = System.currentTimeMillis()
        val epoch = synchronized(fileCacheLock) {
            val cached = fileIndexCache[key]
            if (cached != null && now - cached.cachedAtMs < FILE_INDEX_TTL_MS) {
                return cached
            }
            fileCacheEpochs[key] ?: 0L
        }
        val res = api.listFiles(key)
        val entry = FileIndexEntry(
            entries = res.propertyEntries,
            truncated = res.truncated,
            cachedAtMs = System.currentTimeMillis(),
        )
        synchronized(fileCacheLock) {
            if ((fileCacheEpochs[key] ?: 0L) == epoch) {
                putFileIndexEntryLocked(key, entry)
            }
        }
        return entry
    }

    private fun filterIndexedFiles(entries: List<DirEntry>, queryLower: String, limit: Int): List<FileSearchMatch> =
        entries
            .asSequence()
            .filter { !it.isDir && (queryLower.isEmpty() || it.path.lowercase(Locale.ROOT).contains(queryLower)) }
            .take(limit)
            .map { FileSearchMatch(path = it.path, line = null, text = null) }
            .toList()

    suspend fun searchFileNames(workspace: String, query: String, limit: Int): List<FileSearchMatch> {
        val key = normalizeWorkspacePath(workspace)
        val trimmed = query.trim().lowercase(Locale.ROOT)
        val index = getWorkspaceFileIndex(key)
        val indexed = filterIndexedFiles(index.entries, trimmed, limit)
        if (trimmed.isEmpty() || (!index.truncated && indexed.size >= limit)) {
            return indexed
        }
        val remote = runCatchingSuspend { api.searchFiles(key, trimmed).matches }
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
        val key = normalizeWorkspacePath(workspace)
        val trimmed = query.trim()
        val index = getWorkspaceFileIndex(key)
        val indexed = filterIndexedFiles(index.entries, trimmed.lowercase(Locale.ROOT), limit)
        if (trimmed.isEmpty()) {
            return indexed
        }
        val contentMatches = api.searchFiles(key, trimmed).matches
        if (indexed.isEmpty()) return contentMatches.take(limit)
        val seen = HashSet<String>(indexed.size)
        val combined = ArrayList<FileSearchMatch>(minOf(limit, indexed.size + contentMatches.size))
        for (m in indexed) {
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
        val key = normalizeWorkspacePath(workspace)
        val epoch = if (dir.isNullOrBlank()) synchronized(fileCacheLock) { fileCacheEpochs[key] ?: 0L } else 0L
        val res = api.listFiles(key, dir)
        if (dir.isNullOrBlank()) {
            val entry = FileIndexEntry(
                entries = res.propertyEntries,
                truncated = res.truncated,
                cachedAtMs = System.currentTimeMillis(),
            )
            synchronized(fileCacheLock) {
                if ((fileCacheEpochs[key] ?: 0L) == epoch) {
                    putFileIndexEntryLocked(key, entry)
                }
            }
        }
        return res.propertyEntries to res.truncated
    }

    suspend fun fileBinaryToFile(workspace: String, path: String, destPath: String) {
        val out = File(destPath)
        out.parentFile?.mkdirs()
        api.downloadFile(normalizeWorkspacePath(workspace), path, out)
    }

    suspend fun dictationStart(onEvent: (DictationEvent) -> Unit) {
        val gen: Long
        val prevRead: Job?
        val prevWrite: Job?
        val prevOut: Channel<WsFrame>?
        val prevSession: OkHttpWebSocketSession?
        synchronized(dictationLock) {
            if (shutdownStarted) return
            gen = ++dictationGen
            prevRead = dictationReadJob
            prevWrite = dictationWriteJob
            prevOut = dictationOut
            prevSession = dictationSession
            dictationReadJob = null
            dictationWriteJob = null
            dictationOut = null
            dictationSession = null
        }
        prevRead?.cancel()
        prevWrite?.cancel()
        prevOut?.close()
        prevSession?.close(1000, "Cancelled")

        val tokenResp = api.createTranscribeToken()
        if (synchronized(dictationLock) { shutdownStarted || dictationGen != gen }) return
        val session = api.openAssemblyAiSession(tokenResp.token)
        if (synchronized(dictationLock) { shutdownStarted || dictationGen != gen }) {
            session.close(1000, "Cancelled")
            return
        }

        val outgoing = Channel<WsFrame>(Channel.UNLIMITED)
        val stoppedEmitted = AtomicBoolean(false)
        fun emitStoppedOnce() {
            if (stoppedEmitted.compareAndSet(false, true)) {
                onEvent(DictationEvent.Stopped)
            }
        }

        lateinit var readJob: Job
        val writeJob = scope.launch(start = CoroutineStart.LAZY) {
            try {
                for (frame in outgoing) {
                    when (frame) {
                        is WsFrame.Text -> session.sendText(frame.text)
                        is WsFrame.Binary -> session.sendBytes(frame.bytes)
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "dictation")
                    scope.setTag("orch.action", "ws_write")
                }
                onEvent(DictationEvent.Error(err.message ?: "Dictation stream disconnected"))
                emitStoppedOnce()
                readJob.cancel()
                session.close(1011, "Write failed")
            }
        }
        readJob = scope.launch(start = CoroutineStart.LAZY) {
            try {
                session.incoming.consumeEach { frame ->
                    if (frame is WsFrame.Text) {
                        val obj = try {
                            OrchJson.decodeFromString(JsonObject.serializer(), frame.text)
                        } catch (e: SerializationException) {
                            Sentry.captureException(e) { scope ->
                                scope.setTag("orch.area", "dictation")
                                scope.setTag("orch.action", "ws_decode")
                            }
                            return@consumeEach
                        }
                        when (obj.str("type")) {
                            "Turn" -> {
                                val text = obj.str("transcript")?.trim().orEmpty()
                                if (text.isNotEmpty()) {
                                    val isFinal = obj.bool("end_of_turn") == true &&
                                        obj.bool("turn_is_formatted") != false
                                    onEvent(if (isFinal) DictationEvent.Final(text) else DictationEvent.Partial(text))
                                }
                            }
                            "Termination" -> {
                                emitStoppedOnce()
                                session.close(1000, "Terminated")
                            }
                            "Error" -> onEvent(DictationEvent.Error(obj.str("error") ?: "Transcription error"))
                        }
                    }
                }
                emitStoppedOnce()
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                Sentry.captureException(t) { scope ->
                    scope.setTag("orch.area", "dictation")
                    scope.setTag("orch.action", "ws_read")
                }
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
        val active = synchronized(dictationLock) {
            if (shutdownStarted || dictationGen != gen) {
                false
            } else {
                dictationSession = session
                dictationOut = outgoing
                dictationWriteJob = writeJob
                dictationReadJob = readJob
                true
            }
        }
        if (!active) {
            outgoing.close()
            writeJob.cancel()
            readJob.cancel()
            session.close(1000, "Cancelled")
            return
        }
        writeJob.start()
        readJob.start()
    }

    fun dictationPushPcm(pcm16: ByteArray) {
        val outgoing = synchronized(dictationLock) { dictationOut }
        outgoing?.trySend(WsFrame.Binary(pcm16))
    }

    fun dictationStop() {
        val outgoing: Channel<WsFrame>?
        synchronized(dictationLock) {
            if (dictationSession == null) return
            outgoing = dictationOut
            dictationOut = null
        }
        outgoing?.trySend(WsFrame.Text("""{"type":"Terminate"}"""))
        outgoing?.close()
    }

    fun dictationCancel() {
        val readJob: Job?
        val writeJob: Job?
        val outgoing: Channel<WsFrame>?
        val session: OkHttpWebSocketSession?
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
        if (session != null && !shutdownStarted) {
            session.close(1000, "Cancelled")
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
        val cancelled = AtomicBoolean(false)
        val prevConn: TerminalConnection?
        synchronized(terminalLock) {
            if (shutdownStarted) return
            terminalPending.remove(id)?.set(true)
            terminalPending[id] = cancelled
            prevConn = terminalConnections.remove(id)
        }
        prevConn?.let { closeTerminalConn(it) }

        val normWorkspace = normalizeWorkspacePath(workspace)
        val session = try {
            api.openTerminalSession(normWorkspace, cols, rows)
        } catch (t: Throwable) {
            synchronized(terminalLock) {
                if (terminalPending[id] === cancelled) terminalPending.remove(id)
            }
            throw t
        }
        if (synchronized(terminalLock) { shutdownStarted || cancelled.get() || terminalPending[id] !== cancelled }) {
            synchronized(terminalLock) {
                if (terminalPending[id] === cancelled) terminalPending.remove(id)
            }
            session.close(1000, "Cancelled")
            return
        }

        val outgoing = Channel<WsFrame>(Channel.UNLIMITED)
        val writeJob = scope.launch(start = CoroutineStart.LAZY) {
            try {
                for (frame in outgoing) {
                    when (frame) {
                        is WsFrame.Text -> session.sendText(frame.text)
                        is WsFrame.Binary -> session.sendBytes(frame.bytes)
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (err: Throwable) {
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "terminal")
                    scope.setTag("orch.action", "ws_write")
                    scope.setExtra("workspace", normWorkspace)
                }
            }
        }
        lateinit var conn: TerminalConnection
        val readJob = scope.launch(start = CoroutineStart.LAZY) {
            var exitReceived = false
            try {
                session.incoming.consumeEach { frame ->
                    if (exitReceived) return@consumeEach
                    when (frame) {
                        is WsFrame.Binary -> onData(frame.bytes)
                        is WsFrame.Text -> {
                            val ctrl = try {
                                OrchJson.decodeFromString(TerminalServerFrame.serializer(), frame.text)
                            } catch (e: SerializationException) {
                                Sentry.captureException(e) { scope ->
                                    scope.setTag("orch.area", "terminal")
                                    scope.setTag("orch.action", "ws_decode")
                                    scope.setExtra("workspace", normWorkspace)
                                }
                                onError("Malformed terminal frame")
                                return@consumeEach
                            }
                            when (ctrl) {
                                is TerminalServerFrame.Exit -> {
                                    exitReceived = true
                                    session.close(1000, "Exited")
                                }
                                is TerminalServerFrame.Error -> {
                                    Sentry.captureMessage(ctrl.message) { scope ->
                                        scope.level = SentryLevel.WARNING
                                        scope.setTag("orch.area", "terminal")
                                        scope.setTag("orch.action", "server_error")
                                        scope.setExtra("workspace", normWorkspace)
                                    }
                                    onError(ctrl.message)
                                }
                            }
                        }
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                Sentry.captureException(t) { scope ->
                    scope.setTag("orch.area", "terminal")
                    scope.setTag("orch.action", "ws_read")
                    scope.setExtra("workspace", normWorkspace)
                }
                onError(t.message ?: "Terminal connection lost")
            } finally {
                outgoing.close()
                writeJob.cancel()
                terminalConnections.remove(id, conn)
                onExit()
            }
        }
        conn = TerminalConnection(session = session, outgoing = outgoing, readJob = readJob, writeJob = writeJob)
        val registered = synchronized(terminalLock) {
            val active = !shutdownStarted && !cancelled.get() && terminalPending[id] === cancelled
            if (terminalPending[id] === cancelled) terminalPending.remove(id)
            if (active) {
                terminalConnections[id] = conn
                true
            } else {
                false
            }
        }
        if (!registered) {
            outgoing.close()
            writeJob.cancel()
            readJob.cancel()
            session.close(1000, "Cancelled")
            return
        }
        onOpen()
        writeJob.start()
        readJob.start()
    }

    fun terminalSendBytes(id: String, data: ByteArray) {
        terminalConnections[id]?.outgoing?.trySend(WsFrame.Binary(data))
    }

    fun terminalResize(id: String, cols: Int, rows: Int) {
        val payload = OrchJson.encodeToString(
            TerminalClientFrame.serializer(),
            TerminalClientFrame.Resize(cols = cols.toLong(), rows = rows.toLong()),
        )
        terminalConnections[id]?.outgoing?.trySend(WsFrame.Text(payload))
    }

    private fun closeTerminalConn(conn: TerminalConnection) {
        conn.readJob.cancel()
        conn.writeJob.cancel()
        conn.outgoing.close()
        if (!shutdownStarted) {
            conn.session.close(1000, "Closed")
        }
    }

    fun terminalClose(id: String) {
        val conn = synchronized(terminalLock) {
            terminalPending.remove(id)?.set(true)
            terminalConnections.remove(id)
        } ?: return
        closeTerminalConn(conn)
    }

    fun setEventsActive(active: Boolean) {
        synchronized(eventsLock) {
            if (!active || shutdownStarted) {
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
                            if (err is OrchApiException && err.statusCode == 401) {
                                authRejected = true
                            }
                            Sentry.addBreadcrumb(
                                Breadcrumb().apply {
                                    category = "sse.user_events"
                                    message = "User event stream error"
                                    level = SentryLevel.WARNING
                                    setData("consecutiveErrors", consecutiveErrors.toString())
                                    setData("authRejected", authRejected.toString())
                                }
                            )
                            if (!authRejected && (consecutiveErrors == 1 || consecutiveErrors % 5 == 0)) {
                                Sentry.captureException(err) { scope ->
                                    scope.setTag("orch.area", "sse")
                                    scope.setTag("orch.action", "user_events")
                                    scope.setExtra("consecutiveErrors", consecutiveErrors.toString())
                                }
                            }
                        }
                        .collect { ev ->
                            consecutiveErrors = 0
                            if (ev.seq > 0L) {
                                lastEventId = ev.seq.toString()
                            }
                            userEventChannel.send(ev)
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
                        2_000L
                    }
                    delay(backoffMs)
                }
            }
        }
    }

    fun shutdown() {
        shutdownStarted = true
        authManager.clearOnSessionResetListener(this)
        setEventsActive(false)
        userEventChannel.close()
        dictationCancel()
        closeAllTerminals()
        scope.cancel()
    }

    private companion object {
        const val MAX_CACHED_FILE_INDEXES = 16
        const val FILE_INDEX_TTL_MS = 60_000L
    }
}

private const val MAX_ERROR_BODY_BYTES = 64L * 1024L
