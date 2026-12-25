package com.orch.app.ui

import com.orch.app.data.OrchClientBridge
import com.orch.app.data.runCoreCatching
import io.sentry.Sentry
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import uniffi.orch_protocol.ThreadStatusDto
import uniffi.orch_protocol.ThreadSummaryDto
import java.time.Instant

fun sessionUpdatedMillis(iso: String?): Long =
    iso?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrNull() } ?: 0L

class SessionsController(
    private val scope: CoroutineScope,
    private val core: OrchClientBridge,
    private val workspaceState: MutableStateFlow<WorkspaceUi>,
) {
    private val deleting = HashSet<String>()
    private val deletedTombstones = HashSet<String>()
    private val mutatedDuringRefresh = HashMap<String, ThreadSummaryDto>()
    private var refreshJob: Job? = null
    private var listGeneration: Int = 0
    private var refreshing = false
    private val timestamps = HashMap<String, Long>()

    fun beginBootstrapSync() {
        refreshJob?.cancel()
        listGeneration += 1
        mutatedDuringRefresh.clear()
        deletedTombstones.clear()
        refreshing = true
    }

    fun failBootstrapSync() {
        refreshing = false
        mutatedDuringRefresh.clear()
        deletedTombstones.clear()
    }

    fun applyInitialThreads(list: List<ThreadSummaryDto>) {
        refreshJob?.cancel()
        listGeneration += 1
        commitMerged(list)
    }

    private fun updatedAt(thread: ThreadSummaryDto): Long =
        timestamps.getOrPut(thread.id) { sessionUpdatedMillis(thread.updatedAt) }

    fun upsertThread(thread: ThreadSummaryDto) {
        if (thread.id in deleting) return
        deletedTombstones.remove(thread.id)
        if (refreshing) {
            mutatedDuringRefresh[thread.id] = thread
        }
        val time = sessionUpdatedMillis(thread.updatedAt)
        timestamps[thread.id] = time
        workspaceState.update { state ->
            val updated = state.sessions.toMutableList()
            val old = updated.indexOfFirst { it.id == thread.id }
            if (old >= 0) {
                if (updated[old] == thread) return@update state
                updated.removeAt(old)
            }
            val index = updated.binarySearch { time.compareTo(updatedAt(it)) }
            updated.add(if (index < 0) -index - 1 else index, thread)
            state.copy(sessions = updated)
        }
    }

    fun applyTaskStatus(threadId: String, status: ThreadStatusDto?) {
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
        workspaceState.update { it.copy(sessionSync = it.sessionSync.pending()) }
        refreshJob = scope.launch {
            val res = runCoreCatching { core.api.listThreads() }
            if (generation != listGeneration) return@launch
            res.onSuccess { list ->
                commitMerged(list)
            }.onFailure { err ->
                refreshing = false
                mutatedDuringRefresh.clear()
                deletedTombstones.clear()
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "sessions")
                    scope.setTag("orch.action", "refresh")
                }
                workspaceState.update { state ->
                    state.copy(
                        sessionSync = SyncState.Failed,
                    )
                }
            }
        }
    }

    private fun commitMerged(list: List<ThreadSummaryDto>) {
        refreshing = false
        val merged = LinkedHashMap<String, ThreadSummaryDto>(list.size)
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
        timestamps.clear()
        val fresh = merged.values.sortedByDescending(::updatedAt)
        workspaceState.update { state ->
            state.copy(
                sessions = fresh,
                sessionSync = SyncState.Ready,
            )
        }
    }

    fun markDeleting(id: String): Boolean = deleting.add(id)

    fun unmarkDeleting(id: String) {
        deleting.remove(id)
    }

    fun removeDeleted(id: String) {
        deleting.remove(id)
        timestamps.remove(id)
        mutatedDuringRefresh.remove(id)
        if (refreshing) deletedTombstones.add(id)
        workspaceState.update { state ->
            state.copy(sessions = state.sessions.filterNot { it.id == id })
        }
    }

    fun shutdown() {
        refreshing = false
        refreshJob?.cancel()
    }
}
