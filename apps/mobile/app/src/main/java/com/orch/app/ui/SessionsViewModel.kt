package com.orch.app.ui

import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.ThreadInfo
import com.orch.app.protocol.runCatchingSuspend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

fun sessionUpdatedMillis(iso: String?): Long =
    iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0L

class SessionsViewModel(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
    private val reportError: (Throwable) -> Unit
) {
    private val deleting: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private var refreshDebounceJob: Job? = null
    private var refreshJob: Job? = null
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
        refreshJob?.cancel()
        val userId = core.currentUserId() ?: return
        val generation = ++listGeneration
        refreshJob = scope.launch {
            val res = runCatchingSuspend {
                core.api.listThreads(userId = userId, limit = SESSIONS_PAGE_SIZE)
            }
            if (generation != listGeneration) return@launch
            res.onSuccess { list ->
                val fresh = filterDeleting(list)
                workspaceState.update { state ->
                    state.copy(
                        sessions = fresh,
                        sessionsFailed = false,
                    )
                }
            }.onFailure { err ->
                OrchSentry.captureError(err, area = "sessions", action = "refresh")
                workspaceState.update { state ->
                    state.copy(
                        sessionsFailed = state.sessions.isEmpty(),
                    )
                }
            }
        }
    }

    suspend fun loadSessions(): List<ThreadInfo>? {
        refreshDebounceJob?.cancel()
        val userId = core.currentUserId() ?: return null
        val generation = ++listGeneration
        val list = runCatchingSuspend {
            core.api.listThreads(userId = userId, limit = SESSIONS_PAGE_SIZE)
        }.getOrNull() ?: return null
        val fresh = filterDeleting(list)
        if (generation == listGeneration) {
            workspaceState.update { state ->
                state.copy(sessions = fresh, sessionsFailed = false)
            }
        }
        return fresh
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
                    if (s.id == sessionId && s.isActive) s.copy(state = "idle") else s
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
                        s.copy(state = "active", updatedAt = nextUpdated)
                    } else {
                        s
                    }
                }.sortedByDescending { sessionUpdatedMillis(it.updatedAt) }
            } else {
                listOf(
                    ThreadInfo(
                        id = sessionId,
                        title = "New chat",
                        tags = mapOf("workspaceUri" to workspaceUri),
                        updatedAt = isoNow,
                        state = "active",
                    )
                ) + state.sessions
            }
            state.copy(sessions = updated)
        }
    }

    fun shutdown() {
        refreshDebounceJob?.cancel()
        refreshJob?.cancel()
    }

    private fun filterDeleting(items: List<ThreadInfo>): List<ThreadInfo> =
        if (deleting.isEmpty()) items else items.filterNot { it.id in deleting }

    companion object {
        const val SESSIONS_PAGE_SIZE = 100
        private const val REFRESH_DEBOUNCE_MS = 500L
    }
}
