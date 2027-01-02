package com.orch.app.ui.icons

import android.net.Uri
import androidx.compose.foundation.layout.size
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import java.util.Locale

private val ModelsDevLabAliases = mapOf(
    "x-ai" to "xai",
    "mistralai" to "mistral",
    "z-ai" to "zhipuai",
    "zai" to "zhipuai",
)

fun modelLogoUrl(modelId: String?, provider: String? = null): String? {
    val id = modelId.orEmpty().trim()
    val slash = id.indexOf('/')
    val raw = (if (slash > 0) id.substring(0, slash) else provider.orEmpty())
        .trim()
        .lowercase(Locale.ROOT)
    if (raw.isEmpty()) return null
    val lab = ModelsDevLabAliases[raw] ?: raw
    return "https://models.dev/logos/labs/${Uri.encode(lab)}.svg"
}

@Composable
fun ModelLogo(
    modelId: String?,
    provider: String? = null,
    modifier: Modifier = Modifier,
    size: Dp = 18.dp,
    tint: Color = LocalContentColor.current,
    contentDescription: String? = null
) {
    val url = remember(modelId, provider) { modelLogoUrl(modelId, provider) }
    var failed by remember(url) { mutableStateOf(false) }

    if (url == null || failed) return

    val appContext = LocalContext.current.applicationContext
    val request = remember(url, appContext) {
        ImageRequest.Builder(appContext)
            .data(url)
            .build()
    }
    AsyncImage(
        model = request,
        contentDescription = contentDescription,
        contentScale = ContentScale.Fit,
        colorFilter = ColorFilter.tint(tint),
        onError = { failed = true },
        modifier = modifier.size(size)
    )
}
