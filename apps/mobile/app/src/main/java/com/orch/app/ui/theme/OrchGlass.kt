package com.orch.app.ui.theme

import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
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
}

object OrchGlass {
    private fun createSpecularBorder(
        topAlpha: Float,
        bottomAlpha: Float,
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

    val CardBorder: BorderStroke = createSpecularBorder(topAlpha = 0.13f, bottomAlpha = 0.04f)
    val CardBorderHighlighted: BorderStroke = createSpecularBorder(topAlpha = 0.26f, bottomAlpha = 0.08f)
    val ChipSelectedBorder: BorderStroke = createSpecularBorder(topAlpha = 0.38f, bottomAlpha = 0.14f)
    val BadgeBorder: BorderStroke = createSpecularBorder(topAlpha = 0.16f, bottomAlpha = 0.04f)
    val ButtonBorder: BorderStroke = createSpecularBorder(topAlpha = 0.18f, bottomAlpha = 0.05f)
    val SurfaceBorderStrong: BorderStroke = createSpecularBorder(topAlpha = 0.24f, bottomAlpha = 0.06f)
    val GlassBorderRegular: BorderStroke = createSpecularBorder(topAlpha = 0.28f, bottomAlpha = 0.06f)
    val GlassBorderStrong: BorderStroke = createSpecularBorder(topAlpha = 0.36f, bottomAlpha = 0.08f)
    val DividerColor: Color = OrchGlassHighlight.copy(alpha = 0.09f)

    val ConnectedBorder: BorderStroke = BorderStroke(
        width = 1.dp,
        brush = Brush.verticalGradient(
            colors = listOf(
                OrchSuccess.copy(alpha = 0.42f),
                OrchSuccess.copy(alpha = 0.14f)
            )
        )
    )

    fun cardBorder(highlighted: Boolean = false): BorderStroke =
        if (highlighted) CardBorderHighlighted else CardBorder
}

private val TopScrimBrush = Brush.verticalGradient(
    colors = listOf(
        OrchBackground.copy(alpha = 0.84f),
        OrchBackground.copy(alpha = 0.42f),
        Color.Transparent
    )
)

private val DrawerTintBrush = Brush.verticalGradient(
    colors = listOf(
        OrchObsidianGlow.copy(alpha = 0.30f),
        OrchBackground.copy(alpha = 0.36f),
        OrchObsidianDeep.copy(alpha = 0.44f)
    )
)

private val DrawerBlurStyle = HazeBlurStyle {
    blurRadius(28.dp)
    backgroundColor(OrchBackground.copy(alpha = 0.56f))
}

@Composable
fun Modifier.obsidianGlass(
    hazeState: HazeState,
    shape: RoundedCornerShape = RoundedCornerShape(OrchDimens.ComposerCapsuleRadius),
    clear: Boolean = false,
    tintAlpha: Float = 0.12f,
    strongBorder: Boolean = false
): Modifier {
    val glassHighlight = OrchTheme.colors.glassHighlight
    val surfaceColor = MaterialTheme.colorScheme.surfaceVariant
    val style = remember(shape, clear, tintAlpha, glassHighlight, surfaceColor) {
        val base = if (clear) GlassStyle.clear else GlassStyle.regular
        base.then {
            backgroundColor(surfaceColor.copy(alpha = 0.48f))
            tint(glassHighlight.copy(alpha = tintAlpha))
            shape(shape)
        }
    }
    return this
        .hazeGlass(
            input = HazeInput.Sources(hazeState),
            style = style
        )
        .clip(shape)
        .border(
            border = if (strongBorder) OrchGlass.GlassBorderStrong else OrchGlass.GlassBorderRegular,
            shape = shape
        )
}

fun Modifier.obsidianTopScrim(): Modifier = this.background(brush = TopScrimBrush)

fun Modifier.obsidianFrostedDrawer(
    hazeState: HazeState?
): Modifier = if (hazeState == null) {
    this.obsidianAmbientBackdrop(intensity = 0.65f)
} else {
    this
        .hazeBlur(
            input = HazeInput.Sources(hazeState),
            style = DrawerBlurStyle
        )
        .background(DrawerTintBrush)
}

fun Modifier.drawerEndBorder(
    cornerRadius: Dp = OrchDimens.DrawerCornerRadius,
    border: BorderStroke = OrchGlass.CardBorderHighlighted
): Modifier = this.drawWithCache {
    val strokeWidth = border.width.toPx()
    val inset = strokeWidth / 2f
    val r = cornerRadius.toPx().coerceAtMost(minOf(size.width, size.height / 2f))
    val path = Path().apply {
        if (layoutDirection == LayoutDirection.Ltr) {
            val left = size.width - 2f * r + inset
            val right = size.width - inset
            arcTo(
                rect = Rect(left, inset, right, 2f * r - inset),
                startAngleDegrees = -90f,
                sweepAngleDegrees = 90f,
                forceMoveTo = true
            )
            arcTo(
                rect = Rect(left, size.height - 2f * r + inset, right, size.height - inset),
                startAngleDegrees = 0f,
                sweepAngleDegrees = 90f,
                forceMoveTo = false
            )
        } else {
            val left = inset
            val right = 2f * r - inset
            arcTo(
                rect = Rect(left, inset, right, 2f * r - inset),
                startAngleDegrees = -90f,
                sweepAngleDegrees = -90f,
                forceMoveTo = true
            )
            arcTo(
                rect = Rect(left, size.height - 2f * r + inset, right, size.height - inset),
                startAngleDegrees = 180f,
                sweepAngleDegrees = -90f,
                forceMoveTo = false
            )
        }
    }
    val stroke = Stroke(width = strokeWidth)
    onDrawWithContent {
        drawContent()
        drawPath(path = path, brush = border.brush, style = stroke)
    }
}

fun Modifier.obsidianAmbientBackdrop(intensity: Float = 1f): Modifier = this.drawWithCache {
    val topCenter = Offset(size.width * 0.5f, size.height * 0.08f)
    val topRadius = size.maxDimension * 0.66f
    val topBrush = Brush.radialGradient(
        colors = listOf(
            OrchAccent.copy(alpha = 0.075f * intensity),
            OrchObsidianGlow.copy(alpha = 0.34f * intensity),
            Color.Transparent
        ),
        center = topCenter,
        radius = topRadius
    )

    val lowerCenter = Offset(size.width * 0.86f, size.height * 0.86f)
    val lowerRadius = size.maxDimension * 0.56f
    val lowerBrush = Brush.radialGradient(
        colors = listOf(
            OrchAccentGlow.copy(alpha = 0.045f * intensity),
            OrchObsidianGlow.copy(alpha = 0.22f * intensity),
            Color.Transparent
        ),
        center = lowerCenter,
        radius = lowerRadius
    )

    val leftCenter = Offset(size.width * 0.08f, size.height * 0.52f)
    val leftRadius = size.maxDimension * 0.44f
    val leftBrush = Brush.radialGradient(
        colors = listOf(
            OrchGlassHighlight.copy(alpha = 0.03f * intensity),
            Color.Transparent
        ),
        center = leftCenter,
        radius = leftRadius
    )

    onDrawBehind {
        drawRect(color = OrchBackground)
        drawCircle(brush = topBrush, radius = topRadius, center = topCenter)
        drawCircle(brush = lowerBrush, radius = lowerRadius, center = lowerCenter)
        drawCircle(brush = leftBrush, radius = leftRadius, center = leftCenter)
    }
}

@Composable
fun OrchShimmerText(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = MaterialTheme.typography.bodyMedium.copy(
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum"
    ),
    baseColor: Color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f),
    highlightColor: Color = MaterialTheme.colorScheme.onSurface
) {
    val transition = rememberInfiniteTransition(label = "shimmerText")
    val progress = transition.animateFloat(
        initialValue = -0.5f,
        targetValue = 1.5f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1400, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "shimmerTextProgress"
    )
    val shimmerColors = remember(baseColor, highlightColor) {
        listOf(baseColor, highlightColor, baseColor)
    }
    Text(
        text = text,
        style = style,
        color = baseColor,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = modifier
            .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
            .drawWithContent {
                drawContent()
                val widthPx = size.width.coerceAtLeast(1f)
                val bandWidth = (widthPx * 0.45f).coerceAtLeast(80f)
                val centerX = progress.value * widthPx
                drawRect(
                    brush = Brush.linearGradient(
                        colors = shimmerColors,
                        start = Offset(centerX - bandWidth, 0f),
                        end = Offset(centerX + bandWidth, 0f)
                    ),
                    blendMode = BlendMode.SrcAtop
                )
            }
    )
}

@Composable
fun OrchShimmerBlock(
    modifier: Modifier = Modifier,
    shape: Shape = OrchShapes.extraSmall
) {
    val transition = rememberInfiniteTransition(label = "shimmerBlock")
    val alpha = transition.animateFloat(
        initialValue = 0.05f,
        targetValue = 0.14f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1000, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "shimmerAlpha"
    )
    val highlight = OrchTheme.colors.glassHighlight
    Box(
        modifier = modifier
            .clip(shape)
            .drawBehind {
                drawRect(highlight.copy(alpha = alpha.value))
            }
    )
}
