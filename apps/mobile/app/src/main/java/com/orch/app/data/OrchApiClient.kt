package com.orch.app.data

import com.orch.app.model.ApprovalDecision
import com.orch.app.model.AttachmentInputDto
import com.orch.app.model.AuthExchangeRequest
import com.orch.app.model.AuthExchangeResponseDto
import com.orch.app.model.AuthUserDto
import com.orch.app.model.BootstrapResponseDto
import com.orch.app.model.BudgetStatusDto
import com.orch.app.model.ClientException
import com.orch.app.model.ClientTerminalServerFrame
import com.orch.app.model.ComposioConnectRequestDto
import com.orch.app.model.ComposioConnectResponseDto
import com.orch.app.model.ComposioToolkitDto
import com.orch.app.model.ComposioToolkitsResponseDto
import com.orch.app.model.CreateThreadRequestDto
import com.orch.app.model.FileContentResponseDto
import com.orch.app.model.FileDiffResponseDto
import com.orch.app.model.FileListResponseDto
import com.orch.app.model.FileSearchResponseDto
import com.orch.app.model.InteractionDto
import com.orch.app.model.OkResponseDto
import com.orch.app.model.PushPlatform
import com.orch.app.model.PushRegisterRequestDto
import com.orch.app.model.RegisterWorkspaceRequestDto
import com.orch.app.model.RespondInteractionRequestDto
import com.orch.app.model.SendPromptRequestDto
import com.orch.app.model.StartRunResponseDto
import com.orch.app.model.SteerRunRequestDto
import com.orch.app.model.TerminalClientFrameDto
import com.orch.app.model.TerminalServerFrameDto
import com.orch.app.model.ThinkingLevel
import com.orch.app.model.ThreadSnapshotResponseDto
import com.orch.app.model.ThreadSummaryDto
import com.orch.app.model.ToolPolicyDto
import com.orch.app.model.TranscribeTokenResponseDto
import com.orch.app.model.UpdateThreadRequestDto
import com.orch.app.model.UserEventDto
import com.orch.app.model.WarmWorkspaceRequest
import com.orch.app.model.WorkspaceRefDto
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

fun interface AuthTokenProvider {
    suspend fun bearerToken(forceRefresh: Boolean): String?
}

interface EventStreamListener {
    fun onConnected(reconnected: Boolean)
    fun onEvent(event: UserEventDto)
    fun onDisconnected(reason: String)
}

interface TerminalListener {
    fun onFrame(frame: ClientTerminalServerFrame)
    fun onClosed()
}

interface TranscriptionListener {
    fun onTranscript(text: String, endOfTurn: Boolean, formatted: Boolean)
    fun onError(message: String)
    fun onClosed()
}

class ClientStreamHandle(
    private val cancelled: AtomicBoolean,
    private val job: Job,
    private val activeCall: () -> Call?,
) {
    fun disconnect() {
        if (cancelled.compareAndSet(false, true)) {
            activeCall()?.cancel()
            job.cancel()
        }
    }
}

class ClientTerminalHandle(
    private val webSocket: WebSocket,
) {
    fun writeBytes(data: ByteArray) {
        if (!webSocket.send(data.toByteString())) {
            throw ClientException.Network("Terminal closed")
        }
    }

    fun resize(cols: Int, rows: Int) {
        val text = OrchJson.encodeToString(
            TerminalClientFrameDto.serializer(),
            TerminalClientFrameDto.Resize(cols, rows),
        )
        if (!webSocket.send(text)) {
            throw ClientException.Network("Terminal closed")
        }
    }

    fun disconnect() {
        webSocket.close(1000, null)
    }
}

class ClientTranscriptionHandle(
    private val webSocket: WebSocket,
) {
    fun sendPcm16(pcmBytes: ByteArray) {
        if (!webSocket.send(pcmBytes.toByteString())) {
            throw ClientException.Network("Transcription session closed")
        }
    }

    fun terminate() {
        webSocket.send("""{"type":"Terminate"}""")
    }

    fun disconnect() {
        webSocket.close(1000, null)
    }
}

class OrchApiClient(
    baseUrl: String,
    private val http: OkHttpClient = sharedOkHttp,
    private val tokenProvider: AuthTokenProvider,
) {
    private val currentBaseUrl: String = baseUrl.trim().trimEnd('/')
    private val streamScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val streamHttp: OkHttpClient by lazy {
        http.newBuilder()
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .build()
    }

    suspend fun exchangeAuthCode(code: String, codeVerifier: String): AuthExchangeResponseDto {
        val body = OrchJson.encodeToString(
            AuthExchangeRequest.serializer(),
            AuthExchangeRequest(code = code, codeVerifier = codeVerifier),
        )
        return requestUnauthedJson("POST", "/v1/auth/exchange", body, AuthExchangeResponseDto.serializer())
    }

    suspend fun getMe(): AuthUserDto =
        requestJson("GET", "/v1/auth/me", serializer = AuthUserDto.serializer())

    suspend fun bootstrap(): BootstrapResponseDto =
        requestJson("GET", "/v1/bootstrap", serializer = BootstrapResponseDto.serializer())

    suspend fun getBudget(): BudgetStatusDto =
        requestJson("GET", "/v1/budget", serializer = BudgetStatusDto.serializer())

    suspend fun listWorkspaces(): List<WorkspaceRefDto> =
        requestJson("GET", "/v1/workspaces", serializer = ListSerializer(WorkspaceRefDto.serializer()))

    suspend fun registerWorkspace(
        workspaceUri: String?,
        label: String,
        repoUrl: String?,
        initGit: Boolean,
    ): WorkspaceRefDto {
        val body = OrchJson.encodeToString(
            RegisterWorkspaceRequestDto.serializer(),
            RegisterWorkspaceRequestDto(
                label = label,
                workspaceUri = workspaceUri,
                repoUrl = repoUrl,
                initGit = initGit,
            ),
        )
        return requestJson("POST", "/v1/workspaces", bodyJson = body, serializer = WorkspaceRefDto.serializer())
    }

    suspend fun deleteWorkspace(workspaceUri: String) {
        requestJson(
            method = "DELETE",
            path = "/v1/workspaces",
            query = listOf("workspaceUri" to workspaceUri),
            serializer = OkResponseDto.serializer(),
        )
    }

    suspend fun warmWorkspace(workspaceUri: String) {
        val body = OrchJson.encodeToString(
            WarmWorkspaceRequest.serializer(),
            WarmWorkspaceRequest(workspaceUri),
        )
        requestEmpty("POST", "/v1/workspaces/warm", bodyJson = body)
    }

    suspend fun listThreads(): List<ThreadSummaryDto> =
        requestJson("GET", "/v1/threads", serializer = ListSerializer(ThreadSummaryDto.serializer()))

    suspend fun createThread(
        workspaceUri: String?,
        modelId: String?,
        thinkingLevel: ThinkingLevel?,
    ): ThreadSummaryDto {
        val body = OrchJson.encodeToString(
            CreateThreadRequestDto.serializer(),
            CreateThreadRequestDto(
                workspaceUri = workspaceUri,
                modelId = modelId,
                thinkingLevel = thinkingLevel,
                title = null,
            ),
        )
        return requestJson("POST", "/v1/threads", bodyJson = body, serializer = ThreadSummaryDto.serializer())
    }

    suspend fun getThread(threadId: String): ThreadSnapshotResponseDto =
        requestJson(
            method = "GET",
            pathSegments = listOf("v1", "threads", threadId),
            serializer = ThreadSnapshotResponseDto.serializer(),
        )

    suspend fun updateThread(
        threadId: String,
        title: String?,
        modelId: String?,
        thinkingLevel: ThinkingLevel?,
    ): ThreadSummaryDto {
        val body = OrchJson.encodeToString(
            UpdateThreadRequestDto.serializer(),
            UpdateThreadRequestDto(title = title, modelId = modelId, thinkingLevel = thinkingLevel),
        )
        return requestJson(
            method = "PATCH",
            pathSegments = listOf("v1", "threads", threadId),
            bodyJson = body,
            serializer = ThreadSummaryDto.serializer(),
        )
    }

    suspend fun deleteThread(threadId: String) {
        requestJson(
            method = "DELETE",
            pathSegments = listOf("v1", "threads", threadId),
            serializer = OkResponseDto.serializer(),
        )
    }

    suspend fun startRun(
        threadId: String,
        text: String,
        attachments: List<AttachmentInputDto>,
        modelId: String?,
        thinkingLevel: ThinkingLevel?,
    ): StartRunResponseDto {
        val body = OrchJson.encodeToString(
            SendPromptRequestDto.serializer(),
            SendPromptRequestDto(
                text = text,
                attachments = attachments,
                modelId = modelId,
                thinkingLevel = thinkingLevel,
            ),
        )
        return requestJson(
            method = "POST",
            pathSegments = listOf("v1", "threads", threadId, "runs"),
            bodyJson = body,
            serializer = StartRunResponseDto.serializer(),
        )
    }

    suspend fun steerRun(
        threadId: String,
        text: String,
        attachments: List<AttachmentInputDto>,
    ) {
        val body = OrchJson.encodeToString(
            SteerRunRequestDto.serializer(),
            SteerRunRequestDto(text = text, attachments = attachments),
        )
        requestJson(
            method = "POST",
            pathSegments = listOf("v1", "threads", threadId, "steer"),
            bodyJson = body,
            serializer = OkResponseDto.serializer(),
        )
    }

    suspend fun cancelRun(runId: String) {
        requestJson(
            method = "POST",
            pathSegments = listOf("v1", "runs", runId, "cancel"),
            bodyJson = "",
            serializer = OkResponseDto.serializer(),
        )
    }

    suspend fun respondInteraction(
        interactionId: String,
        decision: ApprovalDecision?,
        answer: String?,
        actionToken: String?,
    ): InteractionDto {
        val body = OrchJson.encodeToString(
            RespondInteractionRequestDto.serializer(),
            RespondInteractionRequestDto(
                decision = decision,
                answer = answer,
                actionToken = actionToken,
            ),
        )
        return requestJson(
            method = "POST",
            pathSegments = listOf("v1", "interactions", interactionId, "respond"),
            bodyJson = body,
            serializer = InteractionDto.serializer(),
        )
    }

    suspend fun listToolPolicies(): List<ToolPolicyDto> =
        requestJson("GET", "/v1/policies", serializer = ListSerializer(ToolPolicyDto.serializer()))

    suspend fun deleteToolPolicy(policyId: String) {
        requestJson(
            method = "DELETE",
            pathSegments = listOf("v1", "policies", policyId),
            serializer = OkResponseDto.serializer(),
        )
    }

    suspend fun listFiles(workspaceUri: String, dir: String?): FileListResponseDto {
        val query = buildList {
            add("workspaceUri" to workspaceUri)
            if (!dir.isNullOrEmpty()) add("dir" to dir)
        }
        return requestJson("GET", "/v1/files", query = query, serializer = FileListResponseDto.serializer())
    }

    suspend fun readFileContent(workspaceUri: String, path: String): FileContentResponseDto =
        requestJson(
            method = "GET",
            path = "/v1/files/content",
            query = listOf("workspaceUri" to workspaceUri, "path" to path),
            serializer = FileContentResponseDto.serializer(),
        )

    suspend fun getThreadFileDiff(threadId: String, path: String): FileDiffResponseDto? =
        try {
            requestJson(
                method = "GET",
                pathSegments = listOf("v1", "threads", threadId, "diff"),
                query = listOf("path" to path),
                serializer = FileDiffResponseDto.serializer(),
            )
        } catch (err: ClientException.Api) {
            if (err.status == 404) null else throw err
        }

    suspend fun downloadFile(workspaceUri: String, path: String): ByteArray = withContext(Dispatchers.IO) {
        val resp = sendAuthed(
            method = "GET",
            path = "/v1/files/content",
            query = listOf("workspaceUri" to workspaceUri, "path" to path, "raw" to "true"),
            bodyJson = null,
        )
        resp.use { r ->
            if (!r.isSuccessful) throw parseHttpError(r)
            try {
                r.body.bytes()
            } catch (e: IOException) {
                throw ClientException.Network("Download failed: ${e.message}", e)
            }
        }
    }

    suspend fun searchFiles(workspaceUri: String, queryText: String): FileSearchResponseDto =
        requestJson(
            method = "GET",
            path = "/v1/files/search",
            query = listOf("workspaceUri" to workspaceUri, "query" to queryText),
            serializer = FileSearchResponseDto.serializer(),
        )

    suspend fun listComposioToolkits(): List<ComposioToolkitDto> =
        requestJson(
            method = "GET",
            path = "/v1/gateway/composio/toolkits",
            serializer = ComposioToolkitsResponseDto.serializer(),
        ).toolkits

    suspend fun connectComposio(toolkit: String, callbackUrl: String?): ComposioConnectResponseDto {
        val body = OrchJson.encodeToString(
            ComposioConnectRequestDto.serializer(),
            ComposioConnectRequestDto(toolkit = toolkit, callbackUrl = callbackUrl),
        )
        return requestJson(
            method = "POST",
            path = "/v1/gateway/composio/connect",
            bodyJson = body,
            serializer = ComposioConnectResponseDto.serializer(),
        )
    }

    suspend fun disconnectComposio(connectionId: String) {
        requestJson(
            method = "DELETE",
            pathSegments = listOf("v1", "gateway", "composio", "connections", connectionId),
            serializer = OkResponseDto.serializer(),
        )
    }

    suspend fun createTranscribeToken(): TranscribeTokenResponseDto =
        requestJson(
            method = "POST",
            path = "/v1/gateway/transcribe/token",
            bodyJson = "",
            serializer = TranscribeTokenResponseDto.serializer(),
        )

    suspend fun registerPushToken(fcmToken: String, deviceLabel: String?) {
        val body = OrchJson.encodeToString(
            PushRegisterRequestDto.serializer(),
            PushRegisterRequestDto(
                platform = PushPlatform.ANDROID_FCM,
                fcmToken = fcmToken,
                deviceLabel = deviceLabel,
            ),
        )
        requestJson(
            method = "POST",
            path = "/v1/push/register",
            bodyJson = body,
            serializer = OkResponseDto.serializer(),
        )
    }

    fun openEventStream(
        workspaceUri: String?,
        sinceSeq: Long?,
        listener: EventStreamListener,
    ): ClientStreamHandle {
        val cancelled = AtomicBoolean(false)
        val activeCallRef = AtomicReference<Call?>(null)
        val job = streamScope.launch {
            var lastId = sinceSeq?.toString()
            var attempt = 0
            var connectedOnce = false

            while (isActive && !cancelled.get()) {
                val token = fetchToken(force = attempt > 0)
                if (token == null) {
                    listener.onDisconnected("Authentication required")
                    if (!sleepBackoff(cancelled, attempt)) break
                    attempt = (attempt + 1).coerceAtMost(6)
                    continue
                }

                val base = "$currentBaseUrl/v1/events".toHttpUrlOrNull()
                if (base == null) {
                    listener.onDisconnected("Invalid events URL")
                    break
                }
                val urlBuilder = base.newBuilder()
                if (!workspaceUri.isNullOrBlank()) {
                    urlBuilder.addQueryParameter("workspaceUri", workspaceUri)
                }
                val reqBuilder = Request.Builder()
                    .url(urlBuilder.build())
                    .header("Authorization", "Bearer $token")
                    .header("Accept", "text/event-stream")
                lastId?.let { reqBuilder.header("Last-Event-ID", it) }

                val call = streamHttp.newCall(reqBuilder.build())
                activeCallRef.set(call)
                try {
                    call.execute().use { resp ->
                        if (!resp.isSuccessful) {
                            val status = resp.code
                            val err = parseHttpError(resp)
                            listener.onDisconnected(err.message ?: "HTTP $status")
                            if (status == 401) {
                                fetchToken(force = true)
                            }
                        } else {
                            attempt = 0
                            val reconnected = connectedOnce
                            connectedOnce = true
                            listener.onConnected(reconnected)
                            val source = resp.body.source()
                            var evName = ""
                            var evId = ""
                            val dataLines = ArrayList<String>()
                            fun flushEvent() {
                                if (evId.isNotEmpty()) lastId = evId
                                val payload = dataLines.joinToString("\n")
                                val name = evName
                                evName = ""
                                evId = ""
                                dataLines.clear()
                                val trimmed = payload.trim()
                                if (name == "heartbeat" || trimmed == "heartbeat" || trimmed.isEmpty()) return
                                runCatching {
                                    OrchJson.decodeFromString(UserEventDto.serializer(), payload)
                                }.onSuccess { dto ->
                                    listener.onEvent(dto)
                                }
                            }

                            while (isActive && !cancelled.get()) {
                                val line = source.readUtf8Line() ?: break
                                when {
                                    line.isEmpty() -> flushEvent()
                                    line.startsWith(":") -> Unit
                                    line.startsWith("event:") -> evName = line.removePrefix("event:").trim()
                                    line.startsWith("id:") -> evId = line.removePrefix("id:").trim()
                                    line.startsWith("data:") -> {
                                        val raw = line.removePrefix("data:")
                                        dataLines.add(if (raw.startsWith(" ")) raw.substring(1) else raw)
                                    }
                                }
                            }
                        }
                    }
                } catch (ce: CancellationException) {
                    throw ce
                } catch (err: IOException) {
                    if (!cancelled.get()) {
                        listener.onDisconnected(err.message ?: "Stream disconnected")
                    }
                } finally {
                    activeCallRef.set(null)
                }

                if (!sleepBackoff(cancelled, attempt)) break
                attempt = (attempt + 1).coerceAtMost(6)
            }
        }
        return ClientStreamHandle(cancelled, job) { activeCallRef.get() }
    }

    suspend fun openTerminal(
        workspaceUri: String,
        cols: Int,
        rows: Int,
        listener: TerminalListener,
    ): ClientTerminalHandle {
        val token = fetchToken(force = false)
            ?: throw ClientException.Unauthorized("Sign in required")
        val httpUrl = "$currentBaseUrl/v1/terminal/ws".toHttpUrlOrNull()
            ?: throw ClientException.InvalidInput("Invalid terminal URL")
        val fullUrl = httpUrl.newBuilder()
            .addQueryParameter("workspaceUri", workspaceUri)
            .addQueryParameter("cols", cols.toString())
            .addQueryParameter("rows", rows.toString())
            .build()

        val request = Request.Builder()
            .url(fullUrl)
            .header("Authorization", "Bearer $token")
            .build()

        val ready = CompletableDeferred<ClientTerminalHandle>()
        val closedNotified = AtomicBoolean(false)
        fun notifyClosedOnce() {
            if (closedNotified.compareAndSet(false, true)) {
                listener.onClosed()
            }
        }

        val ws = streamHttp.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    ready.complete(ClientTerminalHandle(webSocket))
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    listener.onFrame(ClientTerminalServerFrame.Output(bytes.toByteArray()))
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    runCatching {
                        OrchJson.decodeFromString(TerminalServerFrameDto.serializer(), text)
                    }.onSuccess { frame ->
                        when (frame) {
                            is TerminalServerFrameDto.Exit ->
                                listener.onFrame(ClientTerminalServerFrame.Exited(frame.code))
                            is TerminalServerFrameDto.Error ->
                                listener.onFrame(ClientTerminalServerFrame.Error(frame.message))
                        }
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    notifyClosedOnce()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val msg = t.message ?: response?.message ?: "Terminal connection failed"
                    if (!ready.isCompleted) {
                        ready.completeExceptionally(ClientException.Network(msg, t))
                    } else {
                        listener.onFrame(ClientTerminalServerFrame.Error(msg))
                        notifyClosedOnce()
                    }
                }
            },
        )
        return try {
            ready.await()
        } catch (ce: CancellationException) {
            ws.cancel()
            throw ce
        }
    }

    suspend fun openTranscription(
        token: String,
        sampleRate: Int,
        listener: TranscriptionListener,
    ): ClientTranscriptionHandle {
        val base = "https://streaming.assemblyai.com/v3/ws".toHttpUrlOrNull()
            ?: throw ClientException.InvalidInput("Invalid transcription URL")
        val fullUrl = base.newBuilder()
            .addQueryParameter("token", token)
            .addQueryParameter("sample_rate", sampleRate.toString())
            .addQueryParameter("format_turns", "true")
            .build()

        val request = Request.Builder().url(fullUrl).build()
        val ready = CompletableDeferred<ClientTranscriptionHandle>()
        val closedNotified = AtomicBoolean(false)
        fun notifyClosedOnce() {
            if (closedNotified.compareAndSet(false, true)) {
                listener.onClosed()
            }
        }

        val ws = streamHttp.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    ready.complete(ClientTranscriptionHandle(webSocket))
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    val obj = runCatching {
                        OrchJson.decodeFromString(JsonObject.serializer(), text)
                    }.getOrNull() ?: return
                    val msgType = obj["type"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    when (msgType) {
                        "Turn" -> {
                            val transcript = obj["transcript"]?.jsonPrimitive?.contentOrNull.orEmpty()
                            val endOfTurn = obj["end_of_turn"]?.jsonPrimitive?.booleanOrNull ?: false
                            val formatted = obj["turn_is_formatted"]?.jsonPrimitive?.booleanOrNull ?: false
                            listener.onTranscript(transcript, endOfTurn, formatted)
                        }
                        "Termination" -> {
                            webSocket.close(1000, null)
                            notifyClosedOnce()
                        }
                        else -> {
                            obj["error"]?.jsonPrimitive?.contentOrNull?.let { listener.onError(it) }
                        }
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(1000, null)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    notifyClosedOnce()
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    val msg = t.message ?: response?.message ?: "Transcription connection failed"
                    if (!ready.isCompleted) {
                        ready.completeExceptionally(ClientException.Network(msg, t))
                    } else {
                        listener.onError(msg)
                        notifyClosedOnce()
                    }
                }
            },
        )
        return try {
            ready.await()
        } catch (ce: CancellationException) {
            ws.cancel()
            throw ce
        }
    }

    private suspend fun fetchToken(force: Boolean): String? =
        tokenProvider.bearerToken(force)?.trim()?.takeIf { it.isNotEmpty() }

    private suspend fun sleepBackoff(cancelled: AtomicBoolean, attempt: Int): Boolean {
        if (cancelled.get()) return false
        val secs = (1L shl attempt.coerceAtMost(5)).coerceAtMost(30L)
        delay(secs * 1000L)
        return !cancelled.get()
    }

    private suspend fun <R> requestUnauthedJson(
        method: String,
        path: String,
        bodyJson: String?,
        serializer: KSerializer<R>,
    ): R = withContext(Dispatchers.IO) {
        val url = buildUrl(path, emptyList())
        val resp = executeRequest(method, url, bodyJson, token = null)
        resp.use { r ->
            if (!r.isSuccessful) throw parseHttpError(r)
            decodeResponse(r, serializer)
        }
    }

    private suspend fun <R> requestJson(
        method: String,
        path: String = "",
        query: List<Pair<String, String>> = emptyList(),
        bodyJson: String? = null,
        pathSegments: List<String> = emptyList(),
        serializer: KSerializer<R>,
    ): R = withContext(Dispatchers.IO) {
        val resp = sendAuthed(method, path, query, bodyJson, pathSegments)
        resp.use { r ->
            if (!r.isSuccessful) throw parseHttpError(r)
            decodeResponse(r, serializer)
        }
    }

    private suspend fun requestEmpty(
        method: String,
        path: String = "",
        query: List<Pair<String, String>> = emptyList(),
        bodyJson: String? = null,
        pathSegments: List<String> = emptyList(),
    ) = withContext(Dispatchers.IO) {
        val resp = sendAuthed(method, path, query, bodyJson, pathSegments)
        resp.use { r ->
            if (!r.isSuccessful) throw parseHttpError(r)
        }
    }

    private suspend fun sendAuthed(
        method: String,
        path: String = "",
        query: List<Pair<String, String>>,
        bodyJson: String?,
        pathSegments: List<String> = emptyList(),
    ): Response {
        val url = buildUrl(path, query, pathSegments)
        val token = fetchToken(force = false)
        val first = executeRequest(method, url, bodyJson, token)
        if (first.code == 401) {
            val refreshed = fetchToken(force = true)
            if (refreshed != null && refreshed != token) {
                first.close()
                return executeRequest(method, url, bodyJson, refreshed)
            }
        }
        return first
    }

    private fun buildUrl(
        path: String,
        query: List<Pair<String, String>>,
        pathSegments: List<String> = emptyList(),
    ): HttpUrl {
        val parsed = currentBaseUrl.toHttpUrlOrNull()
            ?: throw ClientException.InvalidInput("Invalid request URL: $currentBaseUrl")
        val builder = parsed.newBuilder()
        if (path.isNotEmpty()) {
            builder.addPathSegments(path.trimStart('/'))
        }
        for (segment in pathSegments) {
            builder.addPathSegment(segment)
        }
        for ((k, v) in query) {
            builder.addQueryParameter(k, v)
        }
        return builder.build()
    }

    private fun executeRequest(
        method: String,
        url: HttpUrl,
        bodyJson: String?,
        token: String?,
    ): Response {
        val reqBody: RequestBody? = when {
            bodyJson != null -> bodyJson.toRequestBody(JSON_MEDIA_TYPE)
            method == "POST" || method == "PUT" || method == "PATCH" -> ByteArray(0).toRequestBody(null)
            else -> null
        }
        val builder = Request.Builder()
            .url(url)
            .method(method, reqBody)
        if (token != null) {
            builder.header("Authorization", "Bearer $token")
        }
        val call = http.newCall(builder.build())
        return try {
            call.execute()
        } catch (e: IOException) {
            throw ClientException.Network("Request failed: ${e.message}", e)
        }
    }

    private fun <R> decodeResponse(resp: Response, serializer: KSerializer<R>): R {
        val text = try {
            resp.body.string()
        } catch (e: IOException) {
            throw ClientException.Network("Failed to read response: ${e.message}", e)
        }
        return try {
            OrchJson.decodeFromString(serializer, text)
        } catch (e: Exception) {
            throw ClientException.Serialization("Invalid server response: ${e.message}", e)
        }
    }

    private fun parseHttpError(resp: Response): ClientException {
        val status = resp.code
        val text = runCatching { resp.body.string() }.getOrNull().orEmpty()
        val parsed = runCatching {
            OrchJson.decodeFromString(JsonObject.serializer(), text)
        }.getOrNull()
        if (parsed != null) {
            val code = parsed["code"]?.jsonPrimitive?.contentOrNull
            val msg = parsed["error"]?.jsonPrimitive?.contentOrNull
            if (msg != null) {
                return ClientException.Api(status, code, msg)
            }
        }
        val fallback = text.trim().ifEmpty { "Request failed ($status)" }
        return ClientException.Api(status, null, fallback)
    }

    private companion object {
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
