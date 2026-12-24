package com.orch.app.ui.components

import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.LinearWavyProgressIndicator
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun OrchLoader(
    modifier: Modifier = Modifier,
    size: Dp = 16.dp,
    color: Color = MaterialTheme.colorScheme.onSurfaceVariant
) {
    LoadingIndicator(
        color = color,
        modifier = modifier.size(size)
    )
}

@Composable
fun OrchCenteredLoader(
    modifier: Modifier = Modifier,
    size: Dp = 44.dp,
    color: Color = MaterialTheme.colorScheme.primary
) {
    Box(contentAlignment = Alignment.Center, modifier = modifier.fillMaxSize()) {
        OrchLoader(size = size, color = color)
    }
}

@Composable
fun OrchStatusDot(
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.primary,
    size: Dp = 8.dp
) {
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(color)
    )
}

@Composable
fun OrchRunStatusIndicator(
    waiting: Boolean,
    running: Boolean,
    modifier: Modifier = Modifier
) {
    if (!waiting && !running) return
    val label = stringResource(if (waiting) R.string.waiting_for_you else R.string.working)
    val status = modifier.semantics { stateDescription = label }
    if (waiting) OrchStatusDot(modifier = status) else OrchLoader(size = 15.dp, modifier = status)

}

@Composable
fun OrchProgressRing(
    ratio: Float,
    color: Color,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
) {
    val scheme = MaterialTheme.colorScheme
    CircularProgressIndicator(
        progress = { ratio.coerceIn(0f, 1f) },
        color = color,
        trackColor = scheme.outline,
        strokeWidth = 2.6.dp,
        strokeCap = StrokeCap.Round,
        gapSize = 0.dp,
        modifier = modifier.size(size)
    )
}

@Composable
fun OrchWavyProgress(
    progress: Float?,
    modifier: Modifier = Modifier,
    color: Color = MaterialTheme.colorScheme.primary
) {
    if (progress == null) {
        LinearWavyProgressIndicator(
            color = color,
            trackColor = MaterialTheme.colorScheme.outline,
            modifier = modifier.fillMaxWidth()
        )
    } else {
        LinearWavyProgressIndicator(
            progress = { progress.coerceIn(0f, 1f) },
            color = color,
            trackColor = MaterialTheme.colorScheme.outline,
            modifier = modifier.fillMaxWidth()
        )
    }
}
