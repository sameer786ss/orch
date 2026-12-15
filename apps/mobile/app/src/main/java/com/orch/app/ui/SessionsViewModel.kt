package com.orch.app.ui

import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.model.RunStatus
import com.orch.app.protocol.model.ThreadSummary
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

fun ThreadSummary.isRunning(): Boolean =
    activeRunStatus == RunStatus.RUNNING || activeRunStatus == RunStatus.WAITING_INTERACTION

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

    fun applyInitialThreads(list: List<ThreadSummary>) {
        val fresh = filterDeleting(list)
        workspaceState.update { state ->
            state.copy(sessions = fresh, sessionsFailed = false)
        }
    }

    fun upsertThread(thread: ThreadSummary) {
        if (thread.id in deleting) return
        workspaceState.update { state ->
            val updated = (state.sessions.filterNot { it.id == thread.id } + thread)
                .sortedByDescending { sessionUpdatedMillis(it.updatedAt) }
            state.copy(sessions = updated, sessionsFailed = false)
        }
    }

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
        core.currentUserId() ?: return
        val generation = ++listGeneration
        refreshJob = scope.launch {
            val res = runCatchingSuspend { core.api.listThreads() }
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

    fun markDeleting(id: String): Boolean = deleting.add(id)

    fun unmarkDeleting(id: String) {
        deleting.remove(id)
    }

    fun removeDeleted(id: String) {
        workspaceState.update { state ->
            state.copy(sessions = state.sessions.filterNot { it.id == id })
        }
    }

    private fun filterDeleting(raw: List<ThreadSummary>): List<ThreadSummary> =
        raw.filterNot { it.id in deleting }
            .sortedByDescending { sessionUpdatedMillis(it.updatedAt) }

    fun shutdown() {
        refreshDebounceJob?.cancel()
        refreshJob?.cancel()
    }

    private companion object {
        const val REFRESH_DEBOUNCE_MS = 350L
    }
}
