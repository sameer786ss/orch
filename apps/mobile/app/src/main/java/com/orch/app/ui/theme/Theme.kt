package com.orch.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

enum class OrchWindowWidthClass {
    Compact,  // width < 600.dp (Phones in portrait)
    Medium,   // 600.dp <= width < 840.dp (Tablets in portrait, large foldables unfolded)
    Expanded  // width >= 840.dp (Tablets/Foldables in landscape, ChromeOS desktop windows)
}

enum class OrchWindowHeightClass {
    Compact,  // height < 480.dp (Phones in landscape)
    Medium,   // 480.dp <= height < 900.dp
    Expanded  // height >= 900.dp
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
    return OrchAdaptiveInfo(
        widthClass = widthClass,
        heightClass = heightClass
    )
}

object OrchDimens {
    val ScreenPadding = 16.dp
    val SectionGap = 16.dp
    val ItemGap = 8.dp
    val TightGap = 4.dp
    val CardPaddingH = 16.dp
    val CardPaddingV = 12.dp
    val ButtonHeight = 48.dp
    val TouchTarget = 48.dp
    val TopBarHeight = 60.dp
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
    surfaceContainerLowest = OrchObsidianDeep,
    surfaceContainerLow = OrchSurface,
    surfaceContainer = OrchSurface,
    surfaceContainerHigh = OrchSurfaceElevated,
    surfaceContainerHighest = OrchSurfaceRaised,
    outline = OrchBorder,
    outlineVariant = OrchBorderSubtle,
    error = OrchError,
    onError = OrchTextPrimary
)

@Composable
fun OrchTheme(
    content: @Composable () -> Unit
) {
    val adaptiveInfo = rememberOrchAdaptiveInfo()
    androidx.compose.runtime.CompositionLocalProvider(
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
