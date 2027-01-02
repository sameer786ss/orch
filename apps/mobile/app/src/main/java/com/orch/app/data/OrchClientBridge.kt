package com.orch.app.data

import io.sentry.Breadcrumb
import io.sentry.HttpStatusCodeRange
import io.sentry.Sentry
import io.sentry.SentryLevel
import io.sentry.okhttp.SentryOkHttpInterceptor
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
import com.orch.app.model.DirEntryDto
import com.orch.app.model.FileSearchMatchDto
import com.orch.app.model.UserEventDto
import com.orch.app.model.clientConstants
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

val OrchJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    explicitNulls = false
}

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

val unauthedMobileClient: OrchApiClient by lazy {
    OrchApiClient(
        baseUrl = clientConstants.defaultCloudApiUrl,
        tokenProvider = AuthTokenProvider { null },
    )
}

class OrchClientBridge(val authManager: AuthManager) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val api: OrchApiClient get() = authManager.api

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
    private var lastEventSeq: Long? = null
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

    fun hasLastEventId(): Boolean = (lastEventSeq ?: 0L) > 0L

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
        val matched = cached.index.searchNames(trimmed, limit.coerceAtLeast(0))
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
        if (trimmed.isEmpty()) {
            return cached.index.searchNames("", limit.coerceAtLeast(0))
                .map { FileSearchMatchDto(path = it, line = null, text = null) }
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
                if (event.seq > 0L) {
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
