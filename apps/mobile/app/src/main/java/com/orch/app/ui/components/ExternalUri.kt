package com.orch.app.ui.components

import androidx.compose.ui.platform.UriHandler
import androidx.core.net.toUri
import com.orch.app.data.OrchSentry
import java.util.Locale

private val SAFE_EXTERNAL_SCHEMES = setOf("http", "https", "mailto", "tel")

fun openExternalUri(
    uriHandler: UriHandler,
    rawUrl: String,
    area: String,
    action: String,
) {
    val scheme = runCatching { rawUrl.toUri().scheme?.lowercase(Locale.ROOT) }.getOrNull()
    if (scheme in SAFE_EXTERNAL_SCHEMES) {
        runCatching { uriHandler.openUri(rawUrl) }.onFailure { err ->
            OrchSentry.captureError(err, area = area, action = action)
        }
    }
}
