package com.orch.app.update

import androidx.compose.ui.res.stringResource
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import android.text.format.Formatter
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchButtonStyle
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchWavyProgress

@Composable
fun UpdateSheet(
    state: UpdateState,
    onDownload: () -> Unit,
    onInstall: () -> Unit,
    onRetry: () -> Unit,
    onLater: () -> Unit
) {
    val info = when (state) {
        UpdateState.Idle -> return
        is UpdateState.Available -> state.info
        is UpdateState.Downloading -> state.info
        is UpdateState.Ready -> state.info
        is UpdateState.Installing -> state.info
        is UpdateState.Failed -> state.info
    }
    val context = LocalContext.current
    val totalLabel = info.sizeBytes.takeIf { it > 0L }?.let { Formatter.formatFileSize(context, it) }
    val status = when (state) {
        is UpdateState.Available -> listOfNotNull("Ready to download", totalLabel).joinToString(" · ")
        is UpdateState.Downloading -> {
            val progress = state.progress
            if (progress != null && totalLabel != null) {
                "Downloading · ${Formatter.formatFileSize(context, (info.sizeBytes * progress).toLong())} of $totalLabel"
            } else {
                "Downloading"
            }
        }
        is UpdateState.Ready -> "Downloaded"
        is UpdateState.Installing -> "Installing"
        is UpdateState.Failed -> "Update failed"
        UpdateState.Idle -> return
    }
    val body = when (state) {
        is UpdateState.Available -> if (state.isMetered) {
            "You're on a metered connection, so this may use mobile data."
        } else {
            "A new version of Orch is available."
        }
        is UpdateState.Failed -> state.message
        is UpdateState.Installing -> "Confirm the install if Android asks."
        else -> "Orch closes while Android installs the update. Open it again from your home screen when it's done."
    }

    OrchSheet(onDismiss = onLater, dismissible = state !is UpdateState.Installing) { actions ->
        OrchSheetHeader(
            title = "Orch ${info.tag}",
            subtitle = status,
            onClose = null,
            leading = {
                Image(
                    painter = painterResource(R.drawable.ic_orch_logo),
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(46.dp)
                )
            }
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(14.dp),
            modifier = Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState())
                .padding(start = 24.dp, end = 24.dp, top = 6.dp)
        ) {
            if (state is UpdateState.Downloading) {
                OrchWavyProgress(progress = state.progress)
            }
            Text(
                text = body,
                style = MaterialTheme.typography.bodyMedium,
                color = if (state is UpdateState.Failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 8.dp)
        ) {
            when (state) {
                is UpdateState.Installing -> OrchButton(
                    text = "Installing",
                    onClick = {},
                    loading = true,
                    modifier = Modifier.weight(1f)
                )
                else -> {
                    OrchButton(
                        text = when (state) {
                            is UpdateState.Downloading -> "Hide"
                            is UpdateState.Failed -> stringResource(R.string.close)
                            else -> "Later"
                        },
                        onClick = actions.close,
                        style = OrchButtonStyle.Tonal,
                        modifier = Modifier.weight(1f)
                    )
                    OrchButton(
                        text = when (state) {
                            is UpdateState.Available -> stringResource(R.string.download)
                            is UpdateState.Failed -> stringResource(R.string.try_again)
                            else -> stringResource(R.string.install)
                        },
                        onClick = when (state) {
                            is UpdateState.Available -> onDownload
                            is UpdateState.Failed -> onRetry
                            else -> onInstall
                        },
                        enabled = state !is UpdateState.Downloading,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
        }
    }
}
