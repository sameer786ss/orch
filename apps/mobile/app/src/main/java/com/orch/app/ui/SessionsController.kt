package com.orch.app.ui

import com.orch.app.data.CoreBridge
import com.orch.app.data.OrchSentry
import com.orch.app.protocol.model.ThreadStatus
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.runCatchingSuspend
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

fun sessionUpdatedMillis(iso: String?): Long =
    iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0L

class SessionsController(
    private val scope: CoroutineScope,
    private val core: CoreBridge,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
) {
    private val deleting: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val deletedTombstones: MutableSet<String> = ConcurrentHashMap.newKeySet()
    private val mutatedDuringRefresh = ConcurrentHashMap<String, ThreadSummary>()
    private var refreshJob: Job? = null
    private var listGeneration: Int = 0
    @Volatile
    private var refreshing = false

    fun applyInitialThreads(list: List<ThreadSummary>) {
        refreshJob?.cancel()
        refreshing = false
        listGeneration += 1
        val fresh = filterDeleting(list)
        workspaceState.update { state ->
            state.copy(sessions = fresh, sessionsFailed = false)
        }
    }

    fun upsertThread(thread: ThreadSummary) {
        if (thread.id in deleting) return
        deletedTombstones.remove(thread.id)
        if (refreshing) {
            mutatedDuringRefresh[thread.id] = thread
        }
        workspaceState.update { state ->
            val updated = (state.sessions.filterNot { it.id == thread.id } + thread)
                .sortedByDescending { sessionUpdatedMillis(it.updatedAt) }
            state.copy(sessions = updated, sessionsFailed = false)
        }
    }

    fun applyTaskStatus(threadId: String, status: ThreadStatus?) {
        workspaceState.update { state ->
            val index = state.sessions.indexOfFirst { it.id == threadId }
            if (index < 0) return@update state
            val updated = state.sessions[index].copy(taskStatus = status)
            if (refreshing) mutatedDuringRefresh[threadId] = updated
            state.copy(sessions = state.sessions.toMutableList().also { it[index] = updated })
        }
    }

    fun refreshSessions() {
        refreshJob?.cancel()
        core.currentUserId() ?: return
        val generation = ++listGeneration
        mutatedDuringRefresh.clear()
        refreshing = true
        refreshJob = scope.launch {
            val res = runCatchingSuspend { core.api.listThreads() }
            if (generation != listGeneration) return@launch
            refreshing = false
            res.onSuccess { list ->
                val merged = LinkedHashMap<String, ThreadSummary>(list.size)
                for (item in list) {
                    if (item.id !in deleting && item.id !in deletedTombstones) {
                        merged[item.id] = item
                    }
                }
                for ((id, updated) in mutatedDuringRefresh) {
                    if (id !in deleting && id !in deletedTombstones) {
                        val existing = merged[id]
                        if (existing == null || sessionUpdatedMillis(updated.updatedAt) >= sessionUpdatedMillis(existing.updatedAt)) {
                            merged[id] = updated
                        }
                    }
                }
                mutatedDuringRefresh.clear()
                deletedTombstones.clear()
                val fresh = merged.values.sortedByDescending { sessionUpdatedMillis(it.updatedAt) }
                workspaceState.update { state ->
                    state.copy(
                        sessions = fresh,
                        sessionsFailed = false,
                    )
                }
            }.onFailure { err ->
                mutatedDuringRefresh.clear()
                deletedTombstones.clear()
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
        deleting.remove(id)
        mutatedDuringRefresh.remove(id)
        if (refreshing) deletedTombstones.add(id)
        workspaceState.update { state ->
            state.copy(sessions = state.sessions.filterNot { it.id == id })
        }
    }

    private fun filterDeleting(raw: List<ThreadSummary>): List<ThreadSummary> =
        raw.filterNot { it.id in deleting }
            .sortedByDescending { sessionUpdatedMillis(it.updatedAt) }

    fun shutdown() {
        refreshing = false
        refreshJob?.cancel()
    }
}
