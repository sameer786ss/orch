package com.orch.app.data

import io.sentry.Breadcrumb
import io.sentry.HttpStatusCodeRange
import io.sentry.Sentry
import io.sentry.SentryLevel
import io.sentry.okhttp.SentryOkHttpInterceptor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Response
import uniffi.orch_client.AuthTokenProvider
import uniffi.orch_client.ClientConstants
import uniffi.orch_client.ClientException
import uniffi.orch_client.ClientStreamHandle
import uniffi.orch_client.EventStreamListener
import uniffi.orch_client.OrchMobileClient
import uniffi.orch_client.WorkspaceFileIndex
import uniffi.orch_client.clientNormalizeWorkspacePath
import uniffi.orch_client.clientResolveFileMime
import uniffi.orch_client.getClientConstants
import uniffi.orch_client.pathBasename
import uniffi.orch_client.pathExt
import uniffi.orch_protocol.DirEntryDto
import uniffi.orch_protocol.FileSearchMatchDto
import uniffi.orch_protocol.ThinkingLevel
import uniffi.orch_protocol.UserEventDto
import uniffi.orch_protocol.UserEventPayload
import java.io.EOFException
import java.io.File
import java.io.IOException
import java.net.ConnectException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

val OrchJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
}

val clientConstants: ClientConstants by lazy { getClientConstants() }

val webAppHost: String by lazy { clientConstants.defaultWebAppUrl.trimEnd('/').toHttpUrl().host }

val sharedOkHttp: OkHttpClient by lazy {
    OkHttpClient.Builder()
        .addInterceptor(
            SentryOkHttpInterceptor(
                captureFailedRequests = true,
                failedRequestStatusCodes = listOf(HttpStatusCodeRange(500, 599)),
            )
        )
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()
}

suspend fun Call.awaitResponse(): Response = suspendCancellableCoroutine { cont ->
    cont.invokeOnCancellation { cancel() }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
            if (cont.isActive) cont.resumeWithException(e)
        }

        override fun onResponse(call: Call, response: Response) {
            if (!cont.isActive) {
                response.close()
                return
            }
            cont.resume(response)
        }
    })
}

val unauthedMobileClient: OrchMobileClient by lazy {
    OrchMobileClient(
        baseUrl = clientConstants.defaultCloudApiUrl,
        tokenProvider = object : AuthTokenProvider {
            override fun bearerToken(forceRefresh: Boolean): String? = null
        }
    )
}

fun ThinkingLevel.wireValue(): String = when (this) {
    ThinkingLevel.LOW -> "low"
    ThinkingLevel.MEDIUM -> "medium"
    ThinkingLevel.HIGH -> "high"
}

fun clientThinkingFromWire(raw: String?): ThinkingLevel? = when (raw?.trim()?.lowercase()) {
    "low" -> ThinkingLevel.LOW
    "medium" -> ThinkingLevel.MEDIUM
    "high" -> ThinkingLevel.HIGH
    else -> null
}

fun Throwable.isCancellation(): Boolean =
    this is CancellationException || this is ClientException.Cancelled

fun Throwable.httpStatus(): Int? = when (val root = generateSequence(this) { it.cause }.firstOrNull { it is ClientException }) {
    is ClientException.Api -> root.status
    is ClientException.Unauthorized -> 401
    else -> null
}

fun Throwable.errorCode(): String? = when (val root = generateSequence(this) { it.cause }.firstOrNull { it is ClientException }) {
    is ClientException.Api -> root.code ?: "HTTP_${root.status}"
    is ClientException.Unauthorized -> "UNAUTHENTICATED"
    is ClientException.Network -> "NETWORK"
    is ClientException.InvalidInput -> "INVALID_INPUT"
    is ClientException.Serialization -> "SERIALIZATION"
    else -> null
}

fun Throwable.isAuthFailure(): Boolean {
    val status = httpStatus()
    return status == 401 || status == 403
}

fun Throwable.toUiMessage(): String {
    if (isCancellation()) throw this as? CancellationException ?: CancellationException(message)
    for (cause in generateSequence(this) { it.cause }) {
        when (cause) {
            is ClientException.Api -> return cause.detail
            is ClientException.Unauthorized -> return cause.detail
            is ClientException.Network -> return cause.detail
            is ClientException.InvalidInput -> return cause.detail
            is ClientException.Serialization -> return cause.detail
            is UnknownHostException -> return "No internet connection."
            is SocketTimeoutException -> return "Request timed out."
            is ConnectException,
            is SocketException,
            is EOFException -> return "Connection lost. Please check your network."
        }
    }
    return when (this) {
        is IOException -> message ?: "Connection lost."
        else -> message ?: "Something went wrong."
    }
}

suspend inline fun <T> runCoreCatching(block: () -> T): Result<T> = try {
    Result.success(block())
} catch (ce: CancellationException) {
    throw ce
} catch (ce: ClientException.Cancelled) {
    throw CancellationException(ce.message)
} catch (t: Throwable) {
    Result.failure(t)
}

fun normalizeWorkspaceUri(raw: String?): String {
    val trimmed = raw?.trim().orEmpty().trimEnd('/')
    if (trimmed.isEmpty()) return ""
    if (trimmed == clientConstants.localDefaultWorkspace) {
        return clientConstants.cloudDefaultWorkspace
    }
    return trimmed
}

fun extractFileExtension(name: String): String = pathExt(name)

fun normalizeFilePath(path: String): String = clientNormalizeWorkspacePath(null, path)

fun resolveFileMime(filePath: String, overrideMime: String? = null): String {
    val normalizedInput = if ('.' in filePath || '/' in filePath || '\\' in filePath || filePath.isEmpty()) {
        filePath
    } else {
        "file.$filePath"
    }
    return clientResolveFileMime(normalizedInput, overrideMime)
}

fun artifactDisplayName(path: String): String {
    if (path.startsWith("content://")) {
        val fragment = path.substringAfter("#name=", "")
        if (fragment.isNotEmpty()) return fragment
    }
    val base = pathBasename(path)
    return base.ifEmpty { "File" }
}

fun UserEventDto.seqLong(): Long = seq.toLong()

fun UserEventDto.threadIdOrNull(): String? = when (val p = payload) {
    is UserEventPayload.ThreadCreated -> p.thread.id
    is UserEventPayload.ThreadUpdated -> p.thread.id
    is UserEventPayload.ThreadDeleted -> p.threadId
    is UserEventPayload.RunStarted -> p.threadId
    is UserEventPayload.RunFinished -> p.threadId
    is UserEventPayload.BlockStarted -> p.threadId
    is UserEventPayload.BlockDelta -> p.threadId
    is UserEventPayload.BlockFinished -> p.threadId
    is UserEventPayload.WorkedItemStarted -> p.threadId
    is UserEventPayload.WorkedItemDelta -> p.threadId
    is UserEventPayload.WorkedItemFinished -> p.threadId
    is UserEventPayload.InteractionRequired -> p.threadId
    is UserEventPayload.InteractionResolved -> p.threadId
    is UserEventPayload.UsageUpdated -> p.threadId
    is UserEventPayload.CompactionStarted -> p.threadId
    is UserEventPayload.CompactionFinished -> p.threadId
    is UserEventPayload.StatusUpdated -> p.threadId
    is UserEventPayload.BudgetUpdated,
    is UserEventPayload.WorkspaceFilesChanged,
    is UserEventPayload.WorkspaceDeleted,
    UserEventPayload.ResyncRequired,
    UserEventPayload.Heartbeat -> null
}

class OrchClientBridge(val authManager: AuthManager) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val api: OrchMobileClient get() = authManager.api

    private data class CachedWorkspaceIndex(
        val index: WorkspaceFileIndex,
        val truncated: Boolean,
        val cachedAtMs: Long,
    )

    private val streamLock = Any()
    private val streamMutex = Mutex()
    private var streamJob: Job? = null
    private var streamHandle: ClientStreamHandle? = null
    @Volatile
    private var eventsActive = false
    @Volatile
    private var lastEventSeq: ULong? = null
    private val userEventChannel = Channel<UserEventDto>(capacity = 512)
    val userEvents: Flow<UserEventDto> = userEventChannel.receiveAsFlow()

    private val fileCacheLock = Any()
    private val fileIndexCache = LinkedHashMap<String, CachedWorkspaceIndex>(MAX_CACHED_FILE_INDEXES, 0.75f, true)
    private val fileCacheEpochs = HashMap<String, Long>()

    @Volatile
    private var shutdownStarted = false

    init {
        authManager.setOnSessionResetListener(this) {
            setEventsActive(false)
            lastEventSeq = null
            synchronized(fileCacheLock) {
                fileIndexCache.clear()
                fileCacheEpochs.clear()
            }
        }
    }

    fun hasLastEventId(): Boolean = (lastEventSeq ?: 0UL) > 0UL

    fun clearLastEventId() {
        lastEventSeq = null
    }

    fun currentUserId(): String? = authManager.user.value?.id

    private fun workspaceKey(workspace: String): String =
        normalizeWorkspaceUri(workspace).ifEmpty { clientConstants.cloudDefaultWorkspace }

    fun invalidateFileCache(workspace: String) {
        val key = workspaceKey(workspace)
        synchronized(fileCacheLock) {
            fileCacheEpochs[key] = (fileCacheEpochs[key] ?: 0L) + 1L
            fileIndexCache.remove(key)
        }
    }

    private fun putFileIndexLocked(key: String, entry: CachedWorkspaceIndex) {
        fileIndexCache[key] = entry
        while (fileIndexCache.size > MAX_CACHED_FILE_INDEXES) {
            val eldest = fileIndexCache.entries.iterator().next().key
            fileIndexCache.remove(eldest)
        }
    }

    private suspend fun getWorkspaceFileIndex(workspace: String): CachedWorkspaceIndex {
        val key = workspaceKey(workspace)
        val now = System.currentTimeMillis()
        val epoch = synchronized(fileCacheLock) {
            val cached = fileIndexCache[key]
            if (cached != null && now - cached.cachedAtMs < FILE_INDEX_TTL_MS) {
                return cached
            }
            fileCacheEpochs[key] ?: 0L
        }
        val res = api.listFiles(key, null)
        val idx = WorkspaceFileIndex().apply { replaceEntries(res.entries) }
        val cached = CachedWorkspaceIndex(idx, res.truncated, System.currentTimeMillis())
        synchronized(fileCacheLock) {
            if ((fileCacheEpochs[key] ?: 0L) == epoch) {
                putFileIndexLocked(key, cached)
            }
        }
        return cached
    }

    suspend fun searchFileNames(workspace: String, query: String, limit: Int): List<FileSearchMatchDto> {
        val key = workspaceKey(workspace)
        val trimmed = query.trim()
        val cached = getWorkspaceFileIndex(key)
        val matched = cached.index.searchNames(trimmed, limit.coerceAtLeast(0).toUInt())
            .map { FileSearchMatchDto(path = it, line = null, text = null) }
        if (trimmed.isEmpty() || (!cached.truncated && matched.size >= limit)) {
            return matched
        }
        val remote = runCoreCatching { api.searchFiles(key, trimmed).matches }
            .getOrDefault(emptyList())
        if (remote.isEmpty()) return matched
        val seen = matched.mapTo(HashSet(matched.size)) { it.path }
        val merged = ArrayList<FileSearchMatchDto>(limit)
        merged.addAll(matched)
        for (item in remote) {
            if (seen.add(item.path)) {
                merged.add(FileSearchMatchDto(path = item.path, line = null, text = null))
                if (merged.size >= limit) break
            }
        }
        return merged
    }

    suspend fun files(workspace: String, query: String, limit: Int): List<FileSearchMatchDto> {
        val key = workspaceKey(workspace)
        val trimmed = query.trim()
        val cached = getWorkspaceFileIndex(key)
        val nameHits = cached.index.searchNames(trimmed, limit.coerceAtLeast(0).toUInt())
            .map { FileSearchMatchDto(path = it, line = null, text = null) }
        if (trimmed.isEmpty()) {
            return nameHits
        }
        val contentMatches = api.searchFiles(key, trimmed).matches
        return cached.index.mergeSearch(trimmed, contentMatches, false).matches.take(limit)
    }

    suspend fun fileTree(workspace: String, dir: String?): Pair<List<DirEntryDto>, Boolean> {
        val key = workspaceKey(workspace)
        val epoch = if (dir.isNullOrBlank()) synchronized(fileCacheLock) { fileCacheEpochs[key] ?: 0L } else 0L
        val res = api.listFiles(key, dir)
        if (dir.isNullOrBlank()) {
            val idx = WorkspaceFileIndex().apply { replaceEntries(res.entries) }
            val cached = CachedWorkspaceIndex(idx, res.truncated, System.currentTimeMillis())
            synchronized(fileCacheLock) {
                if ((fileCacheEpochs[key] ?: 0L) == epoch) {
                    putFileIndexLocked(key, cached)
                }
            }
        }
        return res.entries to res.truncated
    }

    suspend fun fileBinaryToFile(workspace: String, path: String, destPath: String) {
        val out = File(destPath)
        out.parentFile?.mkdirs()
        val bytes = api.downloadFile(workspaceKey(workspace), path)
        out.writeBytes(bytes)
    }

    fun setEventsActive(active: Boolean) {
        val prevHandle: ClientStreamHandle?
        val prevJob: Job?
        synchronized(streamLock) {
            if (!active || shutdownStarted) {
                eventsActive = false
                prevHandle = streamHandle
                prevJob = streamJob
                streamHandle = null
                streamJob = null
            } else {
                if (eventsActive && (streamHandle != null || streamJob?.isActive == true)) return
                eventsActive = true
                prevHandle = null
                prevJob = null
            }
        }
        prevHandle?.disconnect()
        prevJob?.cancel()
        if (!active || shutdownStarted) return

        val listener = object : EventStreamListener {
            override fun onConnected(reconnected: Boolean) {}

            override fun onEvent(event: UserEventDto) {
                if (event.seq > 0UL) {
                    lastEventSeq = event.seq
                }
                userEventChannel.trySend(event)
            }

            override fun onDisconnected(reason: String) {
                Sentry.addBreadcrumb(
                    Breadcrumb().apply {
                        category = "sse.user_events"
                        message = "User event stream disconnected: $reason"
                        level = SentryLevel.WARNING
                    }
                )
            }
        }

        val job = scope.launch {
            streamMutex.withLock {
                if (!eventsActive || shutdownStarted) return@withLock
                val handle = api.openEventStream(null, lastEventSeq, listener)
                val shouldClose = synchronized(streamLock) {
                    if (!eventsActive || shutdownStarted) {
                        true
                    } else {
                        streamHandle?.disconnect()
                        streamHandle = handle
                        false
                    }
                }
                if (shouldClose) handle.disconnect()
            }
        }
        synchronized(streamLock) {
            if (eventsActive && !shutdownStarted) {
                streamJob = job
            } else {
                job.cancel()
            }
        }
    }

    fun shutdown() {
        shutdownStarted = true
        authManager.clearOnSessionResetListener(this)
        setEventsActive(false)
        userEventChannel.close()
        scope.cancel()
    }

    private companion object {
        const val MAX_CACHED_FILE_INDEXES = 16
        const val FILE_INDEX_TTL_MS = 60_000L
    }
}
