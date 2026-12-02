package com.orch.app.ui

import com.orch.app.data.CoreBridge
import com.orch.app.data.runCatchingSuspend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import com.orch.app.protocol.SessionSummary
import com.orch.app.protocol.UserEvent

class SessionsViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val reportError: (Throwable) -> Unit
) {
    private val deleting = HashSet<String>()

    fun refreshSessions() {
        scope.launch {
            val res = runCatchingSuspend {
                core.sessionsPage(limit = SESSIONS_PAGE_SIZE, cursor = null)
            }
            res.onSuccess { page ->
                workspaceState.update { state ->
                    state.copy(
                        sessions = filterDeleting(page.items),
                        sessionsFailed = false,
                        sessionsNextCursor = page.nextCursor,
                        loadingMoreSessions = false
                    )
                }
            }.onFailure {
                workspaceState.update { state ->
                    state.copy(sessionsFailed = state.sessions.isEmpty())
                }
            }
        }
    }

    suspend fun loadSessions(): List<SessionSummary>? {
        val page = runCatchingSuspend {
            core.sessionsPage(limit = SESSIONS_PAGE_SIZE, cursor = null)
        }.getOrNull() ?: return null
        workspaceState.update { state ->
            state.copy(
                sessions = filterDeleting(page.items),
                sessionsFailed = false,
                sessionsNextCursor = page.nextCursor,
                loadingMoreSessions = false
            )
        }
        return filterDeleting(page.items)
    }

    fun loadMoreSessions() {
        val current = workspaceState.value
        val cursor = current.sessionsNextCursor ?: return
        if (current.loadingMoreSessions) return
        workspaceState.update { it.copy(loadingMoreSessions = true) }
        scope.launch {
            runCatchingSuspend { core.sessionsPage(limit = SESSIONS_PAGE_SIZE, cursor = cursor) }
                .onSuccess { page ->
                    val filtered = filterDeleting(page.items)
                    workspaceState.update { state ->
                        val existing = state.sessions.mapTo(HashSet()) { it.id }
                        val merged = state.sessions + filtered.filter { existing.add(it.id) }
                        state.copy(
                            sessions = merged,
                            sessionsNextCursor = page.nextCursor,
                            loadingMoreSessions = false
                        )
                    }
                }
                .onFailure { err ->
                    workspaceState.update { it.copy(loadingMoreSessions = false) }
                    reportError(err)
                }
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

    fun markIdle(sessionId: String) {
        workspaceState.update { state ->
            state.copy(
                sessions = state.sessions.map { s ->
                    if (s.id == sessionId && s.running) s.copy(running = false) else s
                }
            )
        }
    }

    fun ensureLiveSession(sessionId: String, workspaceUri: String, nowSecs: Long) {
        workspaceState.update { state ->
            val exists = state.sessions.any { it.id == sessionId }
            val updated = if (exists) {
                state.sessions.map { s ->
                    if (s.id == sessionId) s.copy(running = true, updatedAt = nowSecs) else s
                }
            } else {
                listOf(
                    SessionSummary(
                        id = sessionId,
                        title = null,
                        workspacePath = workspaceUri,
                        updatedAt = nowSecs,
                        contextTokens = 0L,
                        inputTokens = 0L,
                        outputTokens = 0L,
                        cachedTokens = 0L,
                        reasoningTokens = 0L,
                        running = true
                    )
                ) + state.sessions
            }
            state.copy(sessions = updated)
        }
    }

    fun onSessionDeleted(event: UserEvent.SessionDeleted) {
        removeDeleted(event.sessionId)
    }

    private fun filterDeleting(items: List<SessionSummary>): List<SessionSummary> =
        if (deleting.isEmpty()) items else items.filterNot { it.id in deleting }

    companion object {
        const val SESSIONS_PAGE_SIZE = 50
    }
}
