package com.orch.app.ui

import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.SessionSummaryDto
import com.orch.app.protocol.UserEvent
import com.orch.app.protocol.runCatchingSuspend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

fun sessionUpdatedMillis(iso: String): Long =
    runCatching { Instant.parse(iso).toEpochMilli() }.getOrDefault(0L)

class SessionsViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val reportError: (Throwable) -> Unit
) {
    private val deleting: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private var refreshDebounceJob: Job? = null
    private var refreshJob: Job? = null
    private var loadMoreJob: Job? = null
    private var listGeneration: Int = 0

    fun scheduleRefreshSessions() {
        refreshDebounceJob?.cancel()
        refreshDebounceJob = scope.launch {
            delay(REFRESH_DEBOUNCE_MS)
            refreshSessions()
        }
    }

    fun refreshSessions() {
        refreshDebounceJob?.cancel()
        loadMoreJob?.cancel()
        refreshJob?.cancel()
        val generation = ++listGeneration
        refreshJob = scope.launch {
            val res = runCatchingSuspend {
                core.api.listSessions(limit = SESSIONS_PAGE_SIZE, cursor = null)
            }
            if (generation != listGeneration) return@launch
            res.onSuccess { page ->
                val fresh = filterDeleting(page.sessions)
                workspaceState.update { state ->
                    state.copy(
                        sessions = mergePreservingWorkspaceSessions(fresh, state.sessions),
                        sessionsFailed = false,
                        sessionsNextCursor = page.nextCursor,
                        loadingMoreSessions = false
                    )
                }
            }.onFailure { err ->
                OrchSentry.captureError(err, area = "sessions", action = "refresh")
                workspaceState.update { state ->
                    state.copy(
                        sessionsFailed = state.sessions.isEmpty(),
                        loadingMoreSessions = false
                    )
                }
            }
        }
    }

    suspend fun loadSessions(): List<SessionSummaryDto>? {
        refreshDebounceJob?.cancel()
        loadMoreJob?.cancel()
        val generation = ++listGeneration
        val page = runCatchingSuspend {
            core.api.listSessions(limit = SESSIONS_PAGE_SIZE, cursor = null)
        }.getOrNull() ?: return null
        if (generation != listGeneration) return filterDeleting(page.sessions)
        val fresh = filterDeleting(page.sessions)
        workspaceState.update { state ->
            state.copy(
                sessions = mergePreservingWorkspaceSessions(fresh, state.sessions),
                sessionsFailed = false,
                sessionsNextCursor = page.nextCursor,
                loadingMoreSessions = false
            )
        }
        return fresh
    }

    fun loadMoreSessions() {
        val current = workspaceState.value
        val cursor = current.sessionsNextCursor ?: return
        if (current.loadingMoreSessions) return
        val generation = listGeneration
        workspaceState.update { it.copy(loadingMoreSessions = true) }
        loadMoreJob = scope.launch {
            runCatchingSuspend { core.api.listSessions(limit = SESSIONS_PAGE_SIZE, cursor = cursor) }
                .onSuccess { page ->
                    if (generation != listGeneration) return@onSuccess
                    val filtered = filterDeleting(page.sessions)
                    workspaceState.update { state ->
                        val existing = state.sessions.mapTo(HashSet()) { it.id }
                        val merged = (state.sessions + filtered.filter { existing.add(it.id) })
                            .sortedByDescending { sessionUpdatedMillis(it.updatedAt) }
                        state.copy(
                            sessions = merged,
                            sessionsNextCursor = page.nextCursor,
                            loadingMoreSessions = false
                        )
                    }
                }
                .onFailure { err ->
                    if (generation != listGeneration) return@onFailure
                    workspaceState.update { it.copy(loadingMoreSessions = false) }
                    reportError(err)
                }
        }
    }

    fun mergeWorkspaceSessions(items: List<SessionSummaryDto>) {
        val filtered = filterDeleting(items)
        if (filtered.isEmpty()) return
        workspaceState.update { state ->
            val byId = LinkedHashMap<String, SessionSummaryDto>(state.sessions.size + filtered.size)
            for (existing in state.sessions) {
                if (existing.id !in deleting) byId[existing.id] = existing
            }
            for (incoming in filtered) {
                val prev = byId[incoming.id]
                byId[incoming.id] = if (prev == null ||
                    sessionUpdatedMillis(incoming.updatedAt) >= sessionUpdatedMillis(prev.updatedAt)
                ) {
                    incoming
                } else {
                    prev
                }
            }
            state.copy(sessions = byId.values.sortedByDescending { sessionUpdatedMillis(it.updatedAt) })
        }
    }

    fun markDeleting(id: String): Boolean = deleting.add(id)

    fun unmarkDeleting(id: String) {
        deleting.remove(id)
    }

    fun removeDeleted(id: String) {
        workspaceState.update { state ->
            state.copy(sessions = state.sessions.filterNot { it.id == id })
        }
    }

    fun removeWorkspaceSessions(workspaceUri: String) {
        val target = workspaceUri.trim().trimEnd('/')
        if (target.isEmpty()) return
        workspaceState.update { state ->
            state.copy(
                sessions = state.sessions.filterNot {
                    it.workspaceUri.trim().trimEnd('/') == target
                }
            )
        }
    }

    fun markIdle(sessionId: String) {
        workspaceState.update { state ->
            state.copy(
                sessions = state.sessions.map { s ->
                    if (s.id == sessionId && s.isRunning) s.copy(isRunning = false) else s
                }
            )
        }
    }

    fun ensureLiveSession(sessionId: String, workspaceUri: String, nowMillis: Long) {
        if (sessionId in deleting) return
        val isoNow = Instant.ofEpochMilli(nowMillis).toString()
        workspaceState.update { state ->
            val exists = state.sessions.any { it.id == sessionId }
            val updated = if (exists) {
                state.sessions.map { s ->
                    if (s.id == sessionId) {
                        val nextUpdated = if (nowMillis >= sessionUpdatedMillis(s.updatedAt)) isoNow else s.updatedAt
                        s.copy(isRunning = true, updatedAt = nextUpdated)
                    } else {
                        s
                    }
                }.sortedByDescending { sessionUpdatedMillis(it.updatedAt) }
            } else {
                listOf(
                    SessionSummaryDto(
                        id = sessionId,
                        workspaceUri = workspaceUri,
                        title = "New chat",
                        model = "",
                        thinkingLevel = OrchConstants.DEFAULT_THINKING_LEVEL,
                        totalInputTokens = 0L,
                        totalOutputTokens = 0L,
                        latestContextTokens = 0L,
                        totalCostUsd = 0.0,
                        isRunning = true,
                        createdAt = isoNow,
                        updatedAt = isoNow
                    )
                ) + state.sessions
            }
            state.copy(sessions = updated)
        }
    }

    fun onSessionUpdated(event: UserEvent.SessionUpdated) {
        if (event.session.id in deleting) return
        mergeWorkspaceSessions(listOf(event.session))
    }

    fun onSessionDeleted(event: UserEvent.SessionDeleted) {
        removeDeleted(event.sessionId)
    }

    fun shutdown() {
        refreshDebounceJob?.cancel()
        refreshJob?.cancel()
        loadMoreJob?.cancel()
    }

    private fun mergePreservingWorkspaceSessions(
        fresh: List<SessionSummaryDto>,
        previous: List<SessionSummaryDto>
    ): List<SessionSummaryDto> {
        if (previous.isEmpty()) return fresh
        val freshIds = fresh.mapTo(HashSet()) { it.id }
        val minFreshTs = fresh.minOfOrNull { sessionUpdatedMillis(it.updatedAt) } ?: Long.MIN_VALUE
        val carried = previous.filter { old ->
            old.id !in freshIds && old.id !in deleting && sessionUpdatedMillis(old.updatedAt) < minFreshTs
        }
        return if (carried.isEmpty()) fresh else (fresh + carried).sortedByDescending { sessionUpdatedMillis(it.updatedAt) }
    }

    private fun filterDeleting(items: List<SessionSummaryDto>): List<SessionSummaryDto> =
        if (deleting.isEmpty()) items else items.filterNot { it.id in deleting }

    companion object {
        const val SESSIONS_PAGE_SIZE = 50
        private const val REFRESH_DEBOUNCE_MS = 500L
    }
}
