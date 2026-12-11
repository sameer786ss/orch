package com.orch.app.ui.theme

import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import dev.chrisbanes.haze.HazeInput
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.blur.HazeBlurStyle
import dev.chrisbanes.haze.blur.hazeBlur
import dev.chrisbanes.haze.glass.GlassStyle
import dev.chrisbanes.haze.glass.hazeGlass

object OrchMotion {
    val GentleFloat = spring<Float>(
        dampingRatio = 0.88f,
        stiffness = 340f
    )
    val SnappyFloat = spring<Float>(
        dampingRatio = 0.80f,
        stiffness = 560f
    )
    val GentleDp = spring<Dp>(
        dampingRatio = 0.88f,
        stiffness = 360f
    )
    val GentleSize = spring<IntSize>(
        dampingRatio = 0.90f,
        stiffness = 380f
    )
    val GentleOffset = spring<IntOffset>(
        dampingRatio = 0.88f,
        stiffness = 360f
    )
    val ColorSpec = tween<Color>(durationMillis = 180, easing = FastOutSlowInEasing)

    val DisclosureEnter: EnterTransition =
        fadeIn(tween(170, easing = FastOutSlowInEasing)) +
            expandVertically(animationSpec = GentleSize)

    val DisclosureExit: ExitTransition =
        fadeOut(tween(130, easing = FastOutSlowInEasing)) +
            shrinkVertically(animationSpec = GentleSize)

    val BouncySpring = spring<Float>(
        dampingRatio = Spring.DampingRatioLowBouncy,
        stiffness = 420f
    )
}

object OrchGlass {
    fun specularBorder(
        topAlpha: Float = 0.22f,
        bottomAlpha: Float = 0.05f,
        width: Dp = 1.dp
    ): BorderStroke = BorderStroke(
        width = width,
        brush = Brush.verticalGradient(
            colors = listOf(
                OrchGlassHighlight.copy(alpha = topAlpha),
                OrchGlassHighlight.copy(alpha = (topAlpha + bottomAlpha) * 0.35f),
                OrchGlassHighlight.copy(alpha = bottomAlpha)
            )
        )
    )

    fun cardBorder(highlighted: Boolean = false): BorderStroke =
        if (highlighted) {
            specularBorder(topAlpha = 0.26f, bottomAlpha = 0.08f)
        } else {
            specularBorder(topAlpha = 0.13f, bottomAlpha = 0.04f)
        }

    fun connectedBorder(): BorderStroke = BorderStroke(
        width = 1.dp,
        brush = Brush.verticalGradient(
            colors = listOf(
                OrchSuccess.copy(alpha = 0.42f),
                OrchSuccess.copy(alpha = 0.14f)
            )
        )
    )
}

fun Modifier.obsidianGlass(
    hazeState: HazeState,
    shape: RoundedCornerShape = RoundedCornerShape(OrchDimens.ComposerCapsuleRadius),
    clear: Boolean = false,
    tintAlpha: Float = 0.10f,
    borderTopAlpha: Float = 0.24f
): Modifier = composed {
    val style = remember(shape, clear, tintAlpha) {
        val base = if (clear) GlassStyle.clear else GlassStyle.regular
        base.then {
            backgroundColor(OrchSurface.copy(alpha = 0.50f))
            tint(OrchGlassHighlight.copy(alpha = tintAlpha))
            shape(shape)
        }
    }
    this
        .hazeGlass(
            input = HazeInput.Sources(hazeState),
            style = style
        )
        .clip(shape)
        .border(
            border = OrchGlass.specularBorder(topAlpha = borderTopAlpha, bottomAlpha = 0.06f),
            shape = shape
        )
}

fun Modifier.obsidianFrostedBar(
    hazeState: HazeState,
    blurRadius: Dp = 26.dp,
    topEdgeFade: Boolean = true
): Modifier = composed {
    val style = remember(blurRadius) {
        HazeBlurStyle {
            blurRadius(blurRadius)
            backgroundColor(OrchBackground.copy(alpha = 0.64f))
        }
    }
    val wash = remember(topEdgeFade) {
        if (topEdgeFade) {
            Brush.verticalGradient(
                colors = listOf(
                    OrchBackground.copy(alpha = 0.78f),
                    OrchBackground.copy(alpha = 0.54f)
                )
            )
        } else {
            Brush.verticalGradient(
                colors = listOf(
                    OrchBackground.copy(alpha = 0.54f),
                    OrchBackground.copy(alpha = 0.80f)
                )
            )
        }
    }
    this
        .hazeBlur(
            input = HazeInput.Sources(hazeState),
            style = style
        )
        .background(wash)
}

/**
 * Feather-soft top scrim with NO blur pass, so floating [obsidianGlass] pills placed over it
 * refract the live scrolling content cleanly without stacking glass-on-top-of-blur.
 */
fun Modifier.obsidianTopScrim(): Modifier = this.background(
    brush = Brush.verticalGradient(
        colors = listOf(
            OrchBackground.copy(alpha = 0.84f),
            OrchBackground.copy(alpha = 0.42f),
            Color.Transparent
        )
    )
)

/**
 * Real translucent frosted obsidian glass surface for modal navigation drawers.
 * Falls back cleanly to layered ambient obsidian when [hazeState] is null (e.g., permanent tablet rail).
 */
fun Modifier.obsidianFrostedDrawer(
    hazeState: HazeState?
): Modifier = composed {
    if (hazeState == null) {
        this.obsidianAmbientBackdrop(intensity = 0.65f)
    } else {
        val style = remember {
            HazeBlurStyle {
                blurRadius(30.dp)
                backgroundColor(OrchBackground.copy(alpha = 0.66f))
            }
        }
        val tintWash = remember {
            Brush.verticalGradient(
                colors = listOf(
                    OrchObsidianGlow.copy(alpha = 0.76f),
                    OrchBackground.copy(alpha = 0.80f),
                    OrchObsidianDeep.copy(alpha = 0.86f)
                )
            )
        }
        this
            .hazeBlur(
                input = HazeInput.Sources(hazeState),
                style = style
            )
            .background(tintWash)
    }
}

/**
 * Layered obsidian canvas with whisper-subtle warm ember luminance depth
 * so floating glass pills always have genuine depth to refract even in sparse dark chats.
 */
fun Modifier.obsidianAmbientBackdrop(intensity: Float = 1f): Modifier = this.drawBehind {
    drawRect(color = OrchBackground)

    val topRadius = size.maxDimension * 0.66f
    drawCircle(
        brush = Brush.radialGradient(
            colors = listOf(
                OrchAccent.copy(alpha = 0.075f * intensity),
                OrchObsidianGlow.copy(alpha = 0.34f * intensity),
                Color.Transparent
            ),
            center = Offset(size.width * 0.5f, size.height * 0.08f),
            radius = topRadius
        ),
        radius = topRadius,
        center = Offset(size.width * 0.5f, size.height * 0.08f)
    )

    val lowerRadius = size.maxDimension * 0.56f
    drawCircle(
        brush = Brush.radialGradient(
            colors = listOf(
                OrchAccentGlow.copy(alpha = 0.045f * intensity),
                OrchObsidianGlow.copy(alpha = 0.22f * intensity),
                Color.Transparent
            ),
            center = Offset(size.width * 0.86f, size.height * 0.86f),
            radius = lowerRadius
        ),
        radius = lowerRadius,
        center = Offset(size.width * 0.86f, size.height * 0.86f)
    )

    val leftRadius = size.maxDimension * 0.44f
    drawCircle(
        brush = Brush.radialGradient(
            colors = listOf(
                OrchGlassHighlight.copy(alpha = 0.03f * intensity),
                Color.Transparent
            ),
            center = Offset(size.width * 0.08f, size.height * 0.52f),
            radius = leftRadius
        ),
        radius = leftRadius,
        center = Offset(size.width * 0.08f, size.height * 0.52f)
    )
}

@Composable
fun OrchPulsingDot(
    color: Color = OrchRunningPulse,
    size: Dp = 8.dp,
    modifier: Modifier = Modifier
) {
    val transition = rememberInfiniteTransition(label = "pulsingDot")
    val alpha by transition.animateFloat(
        initialValue = 0.35f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 900, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "dotAlpha"
    )
    Box(
        modifier = modifier
            .size(size)
            .clip(CircleShape)
            .background(color.copy(alpha = alpha))
    )
}

@Composable
fun OrchShimmerBlock(
    modifier: Modifier = Modifier,
    shape: Shape = RoundedCornerShape(8.dp)
) {
    val transition = rememberInfiniteTransition(label = "shimmerBlock")
    val alpha by transition.animateFloat(
        initialValue = 0.05f,
        targetValue = 0.14f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1000, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "shimmerAlpha"
    )
    Box(
        modifier = modifier
            .clip(shape)
            .background(OrchGlassHighlight.copy(alpha = alpha))
    )
}
