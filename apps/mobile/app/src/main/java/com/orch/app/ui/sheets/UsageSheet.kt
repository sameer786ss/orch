package com.orch.app.ui.sheets

import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.orch.app.data.clientConstants
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchWavyProgress
import com.orch.app.ui.components.formatTokenCount
import kotlin.math.roundToInt

@Composable
fun UsageSheet(
    promptTokens: Long,
    cachedTokens: Long,
    contextWindow: Long,
    ratio: Float,
    compacting: Boolean,
    onDismiss: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val threshold = clientConstants.compactionThresholdPct / 100f
    val cachedPct = if (promptTokens > 0L) {
        ((cachedTokens.toDouble() / promptTokens.toDouble()) * 100.0).roundToInt().coerceIn(0, 100)
    } else {
        0
    }
    OrchSheet(onDismiss = onDismiss) { actions ->
        OrchSheetHeader(title = "Context", onClose = actions.close)
        Column(modifier = Modifier.verticalScroll(rememberScrollState()).padding(start = 24.dp, end = 24.dp, bottom = 16.dp)) {
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = formatTokenCount(promptTokens),
                    style = MaterialTheme.typography.headlineLarge,
                    color = if (ratio >= threshold) scheme.error else scheme.onSurface
                )
                if (contextWindow > 0L) {
                    Text(
                        text = "of ${formatTokenCount(contextWindow, compactWhole = true)} tokens",
                        style = MaterialTheme.typography.bodyMedium,
                        color = scheme.onSurfaceVariant,
                        modifier = Modifier.padding(bottom = 4.dp)
                    )
                }
            }
            if (contextWindow > 0L) {
                Spacer(Modifier.height(14.dp))
                OrchWavyProgress(progress = ratio, color = if (ratio >= threshold) scheme.error else scheme.primary)
            }
            Spacer(Modifier.height(14.dp))
            Text(
                text = if (compacting) {
                    "Compacting now. Older turns are summarized so the thread can keep going."
                } else {
                    val cachedPrefix = if (promptTokens > 0L) "$cachedPct% cached · " else ""
                    "${cachedPrefix}Orch summarizes older turns automatically at ${clientConstants.compactionThresholdPct}%. Your messages and files are kept."
                },
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Start
            )
        }
    }
}
