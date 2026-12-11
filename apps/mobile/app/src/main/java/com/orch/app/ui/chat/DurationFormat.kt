package com.orch.app.ui.chat

import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay

fun formatDurationSeconds(ms: ULong?): String? {
    if (ms == null || ms < 1_000uL) return null
    val totalSec = ms / 1_000uL
    if (totalSec < 60uL) return "${totalSec}s"
    val mins = totalSec / 60uL
    val secs = totalSec % 60uL
    return if (secs > 0uL) "${mins}m ${secs}s" else "${mins}m"
}

@Composable
fun rememberLiveDurationMs(active: Boolean, durationMs: ULong?): ULong? {
    var liveMs by remember { mutableStateOf(durationMs) }

    LaunchedEffect(active, durationMs) {
        if (!active || durationMs == null) {
            liveMs = durationMs
            return@LaunchedEffect
        }
        val anchor = SystemClock.elapsedRealtime()
        liveMs = durationMs
        while (true) {
            delay(1_000L)
            val delta = (SystemClock.elapsedRealtime() - anchor).coerceAtLeast(0L).toULong()
            liveMs = durationMs + delta
        }
    }

    return if (active) liveMs else durationMs
}
