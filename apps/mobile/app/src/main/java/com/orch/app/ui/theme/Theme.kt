package com.orch.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

enum class OrchWindowWidthClass {
    Compact,
    Medium,
    Expanded
}

enum class OrchWindowHeightClass {
    Compact,
    Medium,
    Expanded
}

@Immutable
data class OrchAdaptiveInfo(
    val widthClass: OrchWindowWidthClass = OrchWindowWidthClass.Compact,
    val heightClass: OrchWindowHeightClass = OrchWindowHeightClass.Medium
) {
    val isExpandedLayout: Boolean
        get() = widthClass == OrchWindowWidthClass.Expanded && heightClass != OrchWindowHeightClass.Compact

    val isMediumOrWider: Boolean
        get() = widthClass != OrchWindowWidthClass.Compact

    val horizontalMargin: Dp
        get() = if (widthClass == OrchWindowWidthClass.Compact) 16.dp else 24.dp
}

val LocalOrchAdaptiveInfo = staticCompositionLocalOf { OrchAdaptiveInfo() }

@Composable
fun rememberOrchAdaptiveInfo(): OrchAdaptiveInfo {
    val containerSize = LocalWindowInfo.current.containerSize
    val density = LocalDensity.current
    return remember(containerSize, density) {
        val widthDp = with(density) { containerSize.width.toDp() }
        val heightDp = with(density) { containerSize.height.toDp() }
        val widthClass = when {
            widthDp < 600.dp -> OrchWindowWidthClass.Compact
            widthDp < 840.dp -> OrchWindowWidthClass.Medium
            else -> OrchWindowWidthClass.Expanded
        }
        val heightClass = when {
            heightDp < 480.dp -> OrchWindowHeightClass.Compact
            heightDp < 900.dp -> OrchWindowHeightClass.Medium
            else -> OrchWindowHeightClass.Expanded
        }
        OrchAdaptiveInfo(
            widthClass = widthClass,
            heightClass = heightClass
        )
    }
}

object OrchDimens {
    val ScreenPadding = 16.dp
    val SectionGap = 16.dp
    val ItemGap = 8.dp
    val TightGap = 4.dp
    val CardPaddingH = 16.dp
    val CardPaddingV = 12.dp
    val ButtonHeight = 48.dp
    val CompactButtonHeight = 40.dp
    val TouchTarget = 48.dp
    val TopBarHeight = 60.dp
    val DividerThickness = 0.75.dp
    val BrandLogoSize = 72.dp
    val ComposerActionVisualSize = 40.dp
    val ComposerCapsuleRadius = 28.dp
    val DrawerCornerRadius = 24.dp
    val AvatarSmall = 34.dp
    val AvatarLarge = 44.dp
    val ContentMaxWidth = 720.dp
    val SupportingPaneWidth = 380.dp
    val PermanentDrawerWidth = 292.dp
    val ModalDrawerMaxWidth = 324.dp
}

val OrchShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(20.dp),
    extraLarge = RoundedCornerShape(26.dp)
)

private val OrchColorScheme = darkColorScheme(
    primary = OrchAccent,
    onPrimary = OrchOnAccent,
    primaryContainer = OrchSurfaceElevated,
    onPrimaryContainer = OrchTextPrimary,
    secondary = OrchAccentGlow,
    onSecondary = OrchOnAccent,
    secondaryContainer = OrchSurfaceRaised,
    onSecondaryContainer = OrchTextPrimary,
    tertiary = OrchSuccess,
    onTertiary = OrchBackground,
    background = OrchBackground,
    onBackground = OrchTextPrimary,
    surface = OrchBackground,
    onSurface = OrchTextPrimary,
    surfaceVariant = OrchSurface,
    onSurfaceVariant = OrchTextSecondary,
    surfaceTint = Color.Transparent,
    inverseSurface = OrchSurfaceElevated,
    inverseOnSurface = OrchTextPrimary,
    inversePrimary = OrchAccent,
    surfaceContainerLowest = OrchObsidianDeep,
    surfaceContainerLow = OrchSurface,
    surfaceContainer = OrchSurface,
    surfaceContainerHigh = OrchSurfaceElevated,
    surfaceContainerHighest = OrchSurfaceRaised,
    outline = OrchBorder,
    outlineVariant = OrchBorderSubtle,
    scrim = Color.Black,
    error = OrchError,
    onError = OrchOnAccent,
    errorContainer = OrchErrorContainer,
    onErrorContainer = OrchOnErrorContainer
)

@Composable
fun OrchTheme(
    content: @Composable () -> Unit
) {
    val adaptiveInfo = rememberOrchAdaptiveInfo()
    CompositionLocalProvider(
        LocalOrchAdaptiveInfo provides adaptiveInfo
    ) {
        MaterialTheme(
            colorScheme = OrchColorScheme,
            typography = Typography,
            shapes = OrchShapes,
            content = content
        )
    }
}
