package com.orch.app.ui.icons

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.orch.app.R

private val CodiconFontFamily = FontFamily(
    Font(R.font.codicon, FontWeight.Normal)
)

object Codicons {
    const val Add: String = "\uEA60"
    const val ArrowDown: String = "\uEA9A"
    const val ArrowLeft: String = "\uEA9B"
    const val ArrowUp: String = "\uEAA1"
    const val Book: String = "\uEAA4"
    const val Check: String = "\uEAB2"
    const val ChevronDown: String = "\uEAB4"
    const val ChevronRight: String = "\uEAB6"
    const val Chip: String = "\uEC19"
    const val ClearAll: String = "\uEABF"
    const val Close: String = "\uEA76"
    const val Copy: String = "\uEBCC"
    const val Download: String = "\uEC74"
    const val Extensions: String = "\uEAE6"
    const val File: String = "\uEA7B"
    const val FileMedia: String = "\uEAEA"
    const val FileText: String = "\uEC5E"
    const val Folder: String = "\uEA83"
    const val FolderOpened: String = "\uEAF7"
    const val Globe: String = "\uEB01"
    const val Graph: String = "\uEB03"
    const val Loading: String = "\uEB19"
    const val Menu: String = "\uEB94"
    const val Mic: String = "\uEC12"
    const val NewFolder: String = "\uEA80"
    const val PrimitiveSquare: String = "\uEA72"
    const val Refresh: String = "\uEB37"
    const val Search: String = "\uEA6D"
    const val SignOut: String = "\uEA6E"
    const val Table: String = "\uEBB7"
    const val Terminal: String = "\uEA85"
    const val Warning: String = "\uEA6C"
}

@Composable
fun Codicon(
    glyph: String,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalContentColor.current,
    autoMirror: Boolean = false
) {
    val density = LocalDensity.current
    val iconSp = with(density) { size.toSp() }
    val mirror = autoMirror && LocalLayoutDirection.current == LayoutDirection.Rtl
    val semanticsModifier = if (contentDescription != null) {
        Modifier.clearAndSetSemantics {
            this.contentDescription = contentDescription
            this.role = Role.Image
        }
    } else {
        Modifier.clearAndSetSemantics {}
    }

    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .size(size)
            .then(if (mirror) Modifier.scale(scaleX = -1f, scaleY = 1f) else Modifier)
            .then(semanticsModifier)
    ) {
        BasicText(
            text = glyph,
            style = TextStyle(
                fontFamily = CodiconFontFamily,
                fontWeight = FontWeight.Normal,
                fontStyle = FontStyle.Normal,
                fontSize = iconSp,
                lineHeight = iconSp,
                color = tint,
                textAlign = TextAlign.Center,
                lineHeightStyle = LineHeightStyle(
                    alignment = LineHeightStyle.Alignment.Center,
                    trim = LineHeightStyle.Trim.Both
                )
            ),
            maxLines = 1,
            softWrap = false
        )
    }
}

@Composable
fun CodiconLoading(
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalContentColor.current,
    contentDescription: String? = null
) {
    val transition = rememberInfiniteTransition(label = "codiconLoading")
    val rotation = transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1000, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "codiconLoadingRotation"
    )
    Codicon(
        glyph = Codicons.Loading,
        contentDescription = contentDescription,
        size = size,
        tint = tint,
        modifier = modifier.graphicsLayer { rotationZ = rotation.value }
    )
}
