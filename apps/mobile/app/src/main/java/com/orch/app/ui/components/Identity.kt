package com.orch.app.ui.components

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.ui.theme.OrchTheme
import java.util.Locale

@Composable
fun OrchTile(
    modifier: Modifier = Modifier,
    size: Dp = 42.dp,
    shape: Shape = MaterialTheme.shapes.medium,
    color: Color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor: Color = MaterialTheme.colorScheme.onSurface,
    content: @Composable () -> Unit
) {
    Surface(
        shape = shape,
        color = color,
        contentColor = contentColor,
        modifier = modifier.size(size)
    ) {
        Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
            content()
        }
    }
}

@Composable
fun OrchAvatar(
    photoUrl: String?,
    fallbackLabel: String?,
    modifier: Modifier = Modifier,
    size: Dp = 40.dp,
    contentDescription: String? = null
) {
    val label = fallbackLabel?.trim()?.takeIf { it.isNotEmpty() } ?: "?"
    val initial = remember(label) {
        String(Character.toChars(label.codePointAt(0))).uppercase(Locale.ROOT)
    }
    val url = photoUrl?.trim()?.takeIf { it.isNotEmpty() }
    var imageLoaded by remember(url) { mutableStateOf(false) }
    Surface(
        shape = CircleShape,
        color = OrchTheme.colors.avatar,
        contentColor = Color.White,
        modifier = modifier.size(size)
    ) {
        Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
            if (!imageLoaded) {
                Text(
                    text = initial,
                    style = if (size >= 52.dp) MaterialTheme.typography.headlineSmall else MaterialTheme.typography.titleMedium
                )
            }
            if (url != null) {
                AsyncImage(
                    model = url,
                    contentDescription = contentDescription,
                    contentScale = ContentScale.Crop,
                    onSuccess = { imageLoaded = true },
                    onError = { imageLoaded = false },
                    modifier = Modifier.fillMaxSize()
                )
            }
        }
    }
}
