package com.orch.app.ui.components

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import android.content.ClipData
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.orch.app.data.OrchSentry
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchCopyButton(
    text: String,
    clipLabel: String,
    contentDescription: String,
    modifier: Modifier = Modifier,
    resetKey: Any? = text
) {
    val clipboard = LocalClipboard.current
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    var copyNonce by remember(resetKey) { mutableIntStateOf(0) }
    var copied by remember(resetKey) { mutableStateOf(false) }
    LaunchedEffect(copyNonce) {
        if (copyNonce > 0) {
            delay(1500)
            copied = false
        }
    }
    val copiedLabel = stringResource(R.string.copied)
    val successColor = OrchTheme.colors.success
    IconButton(
        onClick = {
            scope.launch {
                runCatching {
                    clipboard.setClipEntry(ClipEntry(ClipData.newPlainText(clipLabel, text)))
                    haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                    copied = true
                    copyNonce += 1
                }.onFailure { err ->
                    OrchSentry.captureError(err, area = "ui", action = "copy_clipboard")
                }
            }
        },
        shapes = IconButtonDefaults.shapes(),
        colors = IconButtonDefaults.iconButtonColors(
            contentColor = if (copied) successColor else MaterialTheme.colorScheme.onSurfaceVariant
        ),
        modifier = modifier
            .semantics { this.contentDescription = if (copied) copiedLabel else contentDescription }
    ) {
        Symbol(
            glyph = if (copied) Symbols.Check else Symbols.ContentCopy,
            contentDescription = null,
            size = 20.dp
        )
    }
}
