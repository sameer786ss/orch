package com.orch.app.ui

import com.orch.app.data.CoreBridge
import com.orch.app.data.runCatchingSuspend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import com.orch.app.protocol.SessionSummary
import com.orch.app.protocol.UserEvent
import java.util.concurrent.ConcurrentHashMap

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
                core.sessionsPage(limit = SESSIONS_PAGE_SIZE, cursor = null)
            }
            if (generation != listGeneration) return@launch
            res.onSuccess { page ->
                val fresh = filterDeleting(page.items)
                workspaceState.update { state ->
                    state.copy(
                        sessions = mergePreservingWorkspaceSessions(fresh, state.sessions),
                        sessionsFailed = false,
                        sessionsNextCursor = page.nextCursor,
                        loadingMoreSessions = false
                    )
                }
            }.onFailure {
                workspaceState.update { state ->
                    state.copy(
                        sessionsFailed = state.sessions.isEmpty(),
                        loadingMoreSessions = false
                    )
                }
            }
        }
    }

    suspend fun loadSessions(): List<SessionSummary>? {
        refreshDebounceJob?.cancel()
        loadMoreJob?.cancel()
        val generation = ++listGeneration
        val page = runCatchingSuspend {
            core.sessionsPage(limit = SESSIONS_PAGE_SIZE, cursor = null)
        }.getOrNull() ?: return null
        if (generation != listGeneration) return filterDeleting(page.items)
        val fresh = filterDeleting(page.items)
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
            runCatchingSuspend { core.sessionsPage(limit = SESSIONS_PAGE_SIZE, cursor = cursor) }
                .onSuccess { page ->
                    if (generation != listGeneration) return@onSuccess
                    val filtered = filterDeleting(page.items)
                    workspaceState.update { state ->
                        val existing = state.sessions.mapTo(HashSet()) { it.id }
                        val merged = (state.sessions + filtered.filter { existing.add(it.id) })
                            .sortedByDescending { it.updatedAt }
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

    fun mergeWorkspaceSessions(items: List<SessionSummary>) {
        val filtered = filterDeleting(items)
        if (filtered.isEmpty()) return
        workspaceState.update { state ->
            val byId = LinkedHashMap<String, SessionSummary>(state.sessions.size + filtered.size)
            for (existing in state.sessions) {
                if (existing.id !in deleting) byId[existing.id] = existing
            }
            for (incoming in filtered) {
                val prev = byId[incoming.id]
                byId[incoming.id] = if (prev == null || incoming.updatedAt >= prev.updatedAt) {
                    incoming
                } else {
                    prev
                }
            }
            state.copy(sessions = byId.values.sortedByDescending { it.updatedAt })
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
                    it.workspacePath?.trim()?.trimEnd('/') == target
                }
            )
        }
    }

    fun markIdle(sessionId: String) {
        workspaceState.update { state ->
            state.copy(
                sessions = state.sessions.map { s ->
                    if (s.id == sessionId && s.running) s.copy(running = false) else s
                }
            )
        }
    }

    fun ensureLiveSession(sessionId: String, workspaceUri: String, nowMillis: Long) {
        if (sessionId in deleting) return
        workspaceState.update { state ->
            val exists = state.sessions.any { it.id == sessionId }
            val updated = if (exists) {
                state.sessions.map { s ->
                    if (s.id == sessionId) s.copy(running = true, updatedAt = maxOf(s.updatedAt, nowMillis)) else s
                }.sortedByDescending { it.updatedAt }
            } else {
                listOf(
                    SessionSummary(
                        id = sessionId,
                        title = null,
                        workspacePath = workspaceUri,
                        updatedAt = nowMillis,
                        contextTokens = 0L,
                        running = true
                    )
                ) + state.sessions
            }
            state.copy(sessions = updated)
        }
    }

    fun onSessionChanged(event: UserEvent.SessionChanged) {
        if (event.sessionId in deleting) return
        workspaceState.update { state ->
            val existing = state.sessions.firstOrNull { it.id == event.sessionId }
            val updatedItem = if (existing != null) {
                existing.copy(
                    title = event.title ?: existing.title,
                    workspacePath = event.workspace.ifBlank { existing.workspacePath },
                    running = event.running,
                    updatedAt = maxOf(existing.updatedAt, event.updatedAt)
                )
            } else {
                SessionSummary(
                    id = event.sessionId,
                    title = event.title,
                    workspacePath = event.workspace,
                    updatedAt = event.updatedAt,
                    contextTokens = 0L,
                    running = event.running
                )
            }
            val list = (listOf(updatedItem) + state.sessions.filterNot { it.id == event.sessionId })
                .sortedByDescending { it.updatedAt }
            state.copy(sessions = filterDeleting(list))
        }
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
        fresh: List<SessionSummary>,
        previous: List<SessionSummary>
    ): List<SessionSummary> {
        if (previous.isEmpty()) return fresh
        val freshIds = fresh.mapTo(HashSet()) { it.id }
        val minFreshTs = fresh.minOfOrNull { it.updatedAt } ?: Long.MIN_VALUE
        val carried = previous.filter { old ->
            old.id !in freshIds && old.id !in deleting && old.updatedAt < minFreshTs
        }
        return if (carried.isEmpty()) fresh else (fresh + carried).sortedByDescending { it.updatedAt }
    }

    private fun filterDeleting(items: List<SessionSummary>): List<SessionSummary> =
        if (deleting.isEmpty()) items else items.filterNot { it.id in deleting }

    companion object {
        const val SESSIONS_PAGE_SIZE = 50
        private const val REFRESH_DEBOUNCE_MS = 500L
    }
}
