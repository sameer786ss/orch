package com.orch.app.update

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import io.sentry.Sentry
import io.sentry.SentryLevel
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

sealed interface UpdateInstallEvent {
    data object Succeeded : UpdateInstallEvent
    data class Failed(val message: String) : UpdateInstallEvent
}

object UpdateEvents {
    private val _events = MutableSharedFlow<UpdateInstallEvent>(
        replay = 1,
        extraBufferCapacity = 1,
        onBufferOverflow = BufferOverflow.DROP_OLDEST
    )
    val events: SharedFlow<UpdateInstallEvent> = _events.asSharedFlow()

    fun reportFailure(message: String) {
        _events.tryEmit(UpdateInstallEvent.Failed(message))
    }

    fun reportSuccess() {
        _events.tryEmit(UpdateInstallEvent.Succeeded)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    fun consume() {
        _events.resetReplayCache()
    }
}

class UpdateInstallReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val confirm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirm == null) {
                    UpdateEvents.reportFailure("The update confirmation dialog could not be opened.")
                    return
                }
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching {
                    context.startActivity(confirm)
                }.onFailure { error ->
                    Sentry.captureException(error) { scope ->
                        scope.setTag("orch.area", "update")
                        scope.setTag("orch.action", "open_installer")
                    }
                    UpdateEvents.reportFailure("Unable to open the system update installer.")
                }
            }
            PackageInstaller.STATUS_SUCCESS -> UpdateEvents.reportSuccess()
            PackageInstaller.STATUS_FAILURE_ABORTED -> UpdateEvents.reportFailure("The update was cancelled.")
            else -> {
                val raw = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)?.takeIf { it.isNotBlank() }
                Sentry.captureMessage(raw ?: "PackageInstaller returned failure status") { scope ->
                    scope.level = SentryLevel.WARNING
                    scope.setTag("orch.area", "update")
                    scope.setTag("orch.action", "install_failed")
                }
                UpdateEvents.reportFailure("The update could not be installed.")
            }
        }
    }
}
