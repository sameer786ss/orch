package com.orch.app.update

import android.app.Application
import android.os.SystemClock
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.orch.app.data.runCatchingSuspend
import com.orch.app.data.toApiError
import io.sentry.Sentry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

sealed interface UpdateState {
    data object Idle : UpdateState
    data class Available(val info: UpdateInfo, val isMetered: Boolean) : UpdateState
    data class Downloading(val info: UpdateInfo, val progress: Float?) : UpdateState
    data class Ready(val info: UpdateInfo, val file: File) : UpdateState
    data class Installing(val info: UpdateInfo, val file: File) : UpdateState
    data class Failed(val info: UpdateInfo, val message: String) : UpdateState
}

class UpdateViewModel(application: Application) : AndroidViewModel(application) {
    private val updater = AppUpdater(application)

    private val state = MutableStateFlow<UpdateState>(UpdateState.Idle)
    private val hidden = MutableStateFlow(false)

    val dialog: StateFlow<UpdateState> = combine(state, hidden) { current, dismissed ->
        if (dismissed) UpdateState.Idle else current
    }.stateIn(viewModelScope, SharingStarted.Eagerly, UpdateState.Idle)

    private var job: Job? = null
    private var lastCheck = 0L

    init {
        viewModelScope.launch { updater.cleanStale() }
        viewModelScope.launch {
            UpdateEvents.failures.collect { message ->
                val current = state.value
                if (current is UpdateState.Installing) {
                    state.value = UpdateState.Failed(current.info, message)
                    hidden.value = false
                }
            }
        }
    }

    fun check() {
        val current = state.value
        val now = SystemClock.elapsedRealtime()
        if (hidden.value && (current is UpdateState.Available || current is UpdateState.Ready)) {
            if (lastCheck != 0L && now - lastCheck >= MIN_CHECK_INTERVAL_MS) {
                lastCheck = now
                hidden.value = false
            }
            return
        }
        if (current != UpdateState.Idle || job?.isActive == true) return
        if (lastCheck != 0L && now - lastCheck < MIN_CHECK_INTERVAL_MS) return
        lastCheck = now
        job = viewModelScope.launch {
            val latest = runCatchingSuspend { updater.latest() }.getOrNull() ?: return@launch
            if (latest.versionCode > updater.installedVersion) {
                hidden.value = false
                state.value = UpdateState.Available(latest, isMetered = updater.isMeteredNetwork())
            }
        }
    }

    fun startDownload() {
        val info = when (val current = state.value) {
            is UpdateState.Available -> current.info
            is UpdateState.Failed -> current.info
            else -> return
        }
        job?.cancel()
        job = viewModelScope.launch { download(info) }
    }

    fun retry() = startDownload()

    fun install() {
        val ready = state.value as? UpdateState.Ready ?: return
        if (!updater.canInstall()) {
            updater.openInstallSettings()
            return
        }
        state.value = UpdateState.Installing(ready.info, ready.file)
        viewModelScope.launch {
            runCatchingSuspend { withContext(Dispatchers.IO) { updater.install(ready.file) } }
                .onFailure {
                    Sentry.captureException(it)
                    hidden.value = false
                    state.value = UpdateState.Failed(ready.info, it.message ?: "The update could not be started.")
                }
        }
    }

    fun later() {
        val current = state.value
        if (current is UpdateState.Installing) state.value = UpdateState.Ready(current.info, current.file)
        hidden.value = true
    }

    private suspend fun download(info: UpdateInfo) {
        hidden.value = false
        state.value = UpdateState.Downloading(info, null)
        var lastProgress = -1f
        var lastEmitAt = 0L
        try {
            val file = updater.download(info) { progress ->
                val now = SystemClock.elapsedRealtime()
                if (progress >= 1f || progress - lastProgress >= PROGRESS_MIN_DELTA || now - lastEmitAt >= PROGRESS_MIN_INTERVAL_MS) {
                    lastProgress = progress
                    lastEmitAt = now
                    state.value = UpdateState.Downloading(info, progress)
                }
            }
            state.value = UpdateState.Ready(info, file)
            hidden.value = false
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Throwable) {
            Sentry.captureException(failure)
            state.value = UpdateState.Failed(info, failure.toApiError().message)
            hidden.value = false
        }
    }

    private companion object {
        const val MIN_CHECK_INTERVAL_MS = 30 * 60 * 1000L
        const val PROGRESS_MIN_DELTA = 0.02f
        const val PROGRESS_MIN_INTERVAL_MS = 100L
    }
}
