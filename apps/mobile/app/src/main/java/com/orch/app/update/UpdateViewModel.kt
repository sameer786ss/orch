package com.orch.app.update

import android.app.Application
import android.os.SystemClock
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import io.sentry.Sentry
import com.orch.app.protocol.runCatchingSuspend
import com.orch.app.protocol.toApiError
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

sealed interface UpdateState {
    data object Idle : UpdateState
    data class Available(val info: UpdateInfo, val isMetered: Boolean) : UpdateState
    data class Downloading(val info: UpdateInfo, val progress: Float?) : UpdateState
    data class Ready(val info: UpdateInfo, val file: File) : UpdateState
    data class Installing(val info: UpdateInfo, val file: File) : UpdateState
    data class Failed(val info: UpdateInfo, val message: String, val file: File? = null) : UpdateState
}

private data class UpdateUiSnapshot(
    val state: UpdateState = UpdateState.Idle,
    val hidden: Boolean = false
)

class UpdateViewModel(application: Application) : AndroidViewModel(application) {
    private val updater = AppUpdater(application)

    private val snapshot = MutableStateFlow(UpdateUiSnapshot())

    val dialog: StateFlow<UpdateState> = snapshot
        .map { if (it.hidden) UpdateState.Idle else it.state }
        .stateIn(viewModelScope, SharingStarted.Eagerly, UpdateState.Idle)

    private var job: Job? = null
    private var checkJob: Job? = null
    private var lastCheck = 0L

    init {
        viewModelScope.launch {
            runCatchingSuspend { updater.cleanStale() }.onFailure { err ->
                Sentry.captureException(err) { scope ->
                    scope.setTag("orch.area", "update")
                    scope.setTag("orch.action", "clean_stale")
                }
            }
        }
        checkForUpdate()
        viewModelScope.launch {
            UpdateEvents.events.collect { event ->
                val current = snapshot.value.state
                if (current is UpdateState.Installing) {
                    UpdateEvents.consume()
                    when (event) {
                        UpdateInstallEvent.Succeeded -> {
                            snapshot.value = UpdateUiSnapshot(state = UpdateState.Idle, hidden = false)
                        }
                        is UpdateInstallEvent.Failed -> {
                            snapshot.value = UpdateUiSnapshot(
                                state = UpdateState.Failed(current.info, event.message, current.file),
                                hidden = false
                            )
                        }
                    }
                }
            }
        }
    }

    fun onForeground() {
        val now = SystemClock.elapsedRealtime()
        val snap = snapshot.value
        val intervalElapsed = lastCheck == 0L || now - lastCheck >= MIN_CHECK_INTERVAL_MS
        if (snap.hidden && (snap.state is UpdateState.Available || snap.state is UpdateState.Ready)) {
            if (intervalElapsed) {
                snapshot.update { it.copy(hidden = false) }
                checkForUpdate()
            }
            return
        }
        if (intervalElapsed) {
            checkForUpdate()
        }
    }

    private fun checkForUpdate() {
        if (checkJob?.isActive == true) return
        checkJob = viewModelScope.launch {
            val info = runCatchingSuspend { updater.checkLatest() }
                .onFailure { err ->
                    Sentry.captureException(err) { scope ->
                        scope.setTag("orch.area", "update")
                        scope.setTag("orch.action", "check_latest")
                    }
                }
                .getOrNull() ?: return@launch
            lastCheck = SystemClock.elapsedRealtime()
            if (info.versionCode <= updater.installedVersion) return@launch
            snapshot.update { current ->
                when (val s = current.state) {
                    UpdateState.Idle -> UpdateUiSnapshot(
                        state = UpdateState.Available(info, isMetered = updater.isMeteredNetwork()),
                        hidden = false
                    )
                    is UpdateState.Available,
                    is UpdateState.Failed -> {
                        val existingCode = when (s) {
                            is UpdateState.Available -> s.info.versionCode
                            is UpdateState.Failed -> s.info.versionCode
                        }
                        if (info.versionCode > existingCode) {
                            UpdateUiSnapshot(
                                state = UpdateState.Available(info, isMetered = updater.isMeteredNetwork()),
                                hidden = false
                            )
                        } else {
                            current
                        }
                    }
                    else -> current
                }
            }
        }
    }

    fun startDownload() {
        val info = when (val current = snapshot.value.state) {
            is UpdateState.Available -> current.info
            is UpdateState.Failed -> current.info
            else -> return
        }
        job?.cancel()
        job = viewModelScope.launch { download(info) }
    }

    fun retry() {
        val failed = snapshot.value.state as? UpdateState.Failed ?: return
        val existingFile = failed.file?.takeIf { it.isFile }
        if (existingFile != null) {
            launchInstall(failed.info, existingFile)
        } else {
            startDownload()
        }
    }

    fun install() {
        val ready = snapshot.value.state as? UpdateState.Ready ?: return
        launchInstall(ready.info, ready.file)
    }

    private fun launchInstall(info: UpdateInfo, file: File) {
        if (!updater.canInstall()) {
            if (!updater.openInstallSettings()) {
                snapshot.value = UpdateUiSnapshot(
                    state = UpdateState.Failed(info, "Unable to open install permission settings.", file),
                    hidden = false
                )
            }
            return
        }
        UpdateEvents.consume()
        snapshot.value = UpdateUiSnapshot(state = UpdateState.Installing(info, file), hidden = false)
        viewModelScope.launch {
            runCatchingSuspend { withContext(Dispatchers.IO) { updater.install(file) } }
                .onFailure {
                    Sentry.captureException(it) { scope ->
                        scope.setTag("orch.area", "update")
                        scope.setTag("orch.action", "install_start")
                    }
                    snapshot.value = UpdateUiSnapshot(
                        state = UpdateState.Failed(
                            info,
                            it.message?.takeIf(String::isNotBlank) ?: "Unable to start installation.",
                            file
                        ),
                        hidden = false
                    )
                }
        }
    }

    fun later() {
        snapshot.update { it.copy(hidden = true) }
    }

    private suspend fun download(info: UpdateInfo) {
        snapshot.value = UpdateUiSnapshot(state = UpdateState.Downloading(info, null), hidden = false)
        var lastProgress = -1f
        var lastEmitAt = 0L
        try {
            val file = updater.download(info) { progress ->
                val now = SystemClock.elapsedRealtime()
                if (progress >= 1f || progress - lastProgress >= PROGRESS_MIN_DELTA || now - lastEmitAt >= PROGRESS_MIN_INTERVAL_MS) {
                    lastProgress = progress
                    lastEmitAt = now
                    snapshot.update { it.copy(state = UpdateState.Downloading(info, progress)) }
                }
            }
            snapshot.value = UpdateUiSnapshot(state = UpdateState.Ready(info, file), hidden = false)
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (failure: Throwable) {
            Sentry.captureException(failure) { scope ->
                scope.setTag("orch.area", "update")
                scope.setTag("orch.action", "download")
            }
            snapshot.value = UpdateUiSnapshot(
                state = UpdateState.Failed(info, failure.toApiError().message),
                hidden = false
            )
        }
    }

    private companion object {
        const val MIN_CHECK_INTERVAL_MS = 30 * 60 * 1000L
        const val PROGRESS_MIN_DELTA = 0.02f
        const val PROGRESS_MIN_INTERVAL_MS = 100L
    }
}
