package com.orch.app.update

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.formatByteSize

@Composable
fun UpdateDialog(
    state: UpdateState,
    onDownload: () -> Unit,
    onRestart: () -> Unit,
    onRetry: () -> Unit,
    onLater: () -> Unit
) {
    if (state is UpdateState.Idle) return

    val context = LocalContext.current
    val title: String
    val message: String
    when (state) {
        is UpdateState.Available -> {
            title = "Update available"
            val sizeLabel = if (state.info.sizeBytes > 0L) " (${formatByteSize(context, state.info.sizeBytes)})" else ""
            val meteredNote = if (state.isMetered) {
                " You're on a metered network, so mobile data may be used."
            } else {
                ""
            }
            message = "Orch ${state.info.tag}$sizeLabel is ready to download.$meteredNote"
        }
        is UpdateState.Downloading -> {
            title = "Updating Orch"
            message = "Downloading ${state.info.tag}…"
        }
        is UpdateState.Ready -> {
            title = "Update ready"
            message = "${state.info.tag} is downloaded. Orch will close while Android installs it, " +
                "then open it again from your home screen."
        }
        is UpdateState.Installing -> {
            title = "Installing update"
            message = "Confirm the install if Android asks."
        }
        is UpdateState.Failed -> {
            title = "Update failed"
            message = state.message
        }
    }

    val confirmLabel = when (state) {
        is UpdateState.Available -> "Download"
        is UpdateState.Ready -> "Restart"
        is UpdateState.Failed -> "Try again"
        else -> null
    }
    val onConfirm: (() -> Unit)? = when (state) {
        is UpdateState.Available -> onDownload
        is UpdateState.Ready -> onRestart
        is UpdateState.Failed -> onRetry
        else -> null
    }
    val dismissLabel = when (state) {
        is UpdateState.Installing -> null
        is UpdateState.Downloading -> "Hide"
        is UpdateState.Failed -> "Close"
        else -> "Later"
    }
    val cancellable = state !is UpdateState.Installing

    OrchAlertDialog(
        title = title,
        onDismiss = onLater,
        confirmLabel = confirmLabel,
        onConfirm = onConfirm,
        confirmColor = MaterialTheme.colorScheme.primary,
        dismissLabel = dismissLabel,
        cancellable = cancellable
    ) {
        Text(
            text = message,
            style = MaterialTheme.typography.bodyMedium,
            color = if (state is UpdateState.Failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
        )
        when (state) {
            is UpdateState.Downloading -> {
                val progress = state.progress
                if (progress == null) {
                    LinearProgressIndicator(
                        modifier = Modifier.fillMaxWidth(),
                        color = MaterialTheme.colorScheme.primary,
                        trackColor = MaterialTheme.colorScheme.surfaceContainerLowest
                    )
                } else {
                    LinearProgressIndicator(
                        progress = { progress },
                        modifier = Modifier.fillMaxWidth(),
                        color = MaterialTheme.colorScheme.primary,
                        trackColor = MaterialTheme.colorScheme.surfaceContainerLowest
                    )
                }
            }
            is UpdateState.Installing -> Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(
                    modifier = Modifier.size(20.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.primary
                )
            }
            else -> Unit
        }
    }
}
