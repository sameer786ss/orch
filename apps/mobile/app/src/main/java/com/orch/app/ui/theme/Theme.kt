package com.orch.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.window.core.layout.WindowSizeClass

@Immutable
data class OrchAdaptiveInfo(
    val isMediumOrWider: Boolean = false,
    val isExpandedLayout: Boolean = false,
) {
    val horizontalMargin: Dp
        get() = if (isMediumOrWider) 24.dp else 16.dp
}

val LocalOrchAdaptiveInfo = staticCompositionLocalOf { OrchAdaptiveInfo() }

@Composable
fun rememberOrchAdaptiveInfo(): OrchAdaptiveInfo {
    val sizeClass = currentWindowAdaptiveInfoV2().windowSizeClass
    val isMediumOrWider = sizeClass.isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_MEDIUM_LOWER_BOUND)
    val isExpandedWidth = sizeClass.isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_EXPANDED_LOWER_BOUND)
    val isMediumOrTallerHeight = sizeClass.isHeightAtLeastBreakpoint(WindowSizeClass.HEIGHT_DP_MEDIUM_LOWER_BOUND)
    return remember(isMediumOrWider, isExpandedWidth, isMediumOrTallerHeight) {
        OrchAdaptiveInfo(
            isMediumOrWider = isMediumOrWider,
            isExpandedLayout = isExpandedWidth && isMediumOrTallerHeight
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
    onPrimary = OrchBackground,
    primaryContainer = OrchSurfaceElevated,
    onPrimaryContainer = OrchTextPrimary,
    secondary = OrchAccentGlow,
    onSecondary = OrchBackground,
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
    inverseSurface = OrchTextPrimary,
    inverseOnSurface = OrchBackground,
    inversePrimary = OrchAccent,
    surfaceContainerLowest = OrchObsidianDeep,
    surfaceContainerLow = OrchObsidianDeep,
    surfaceContainer = OrchSurface,
    surfaceContainerHigh = OrchSurfaceElevated,
    surfaceContainerHighest = OrchSurfaceRaised,
    outline = OrchBorder,
    outlineVariant = OrchBorderSubtle,
    scrim = OrchObsidianDeep,
    error = OrchError,
    onError = OrchBackground,
    errorContainer = OrchErrorContainer,
    onErrorContainer = OrchOnErrorContainer
)

@Immutable
data class OrchExtendedColors(
    val glassHighlight: Color = OrchGlassHighlight,
    val obsidianDeep: Color = OrchObsidianDeep,
    val obsidianGlow: Color = OrchObsidianGlow,
    val accentGlow: Color = OrchAccentGlow,
    val success: Color = OrchSuccess,
    val warning: Color = OrchWarning,
    val officeWord: Color = OrchOfficeWord,
    val officeExcel: Color = OrchOfficeExcel,
    val officePowerPoint: Color = OrchOfficePowerPoint,
)

val LocalOrchColors = staticCompositionLocalOf { OrchExtendedColors() }

object OrchTheme {
    val colors: OrchExtendedColors
        @Composable
        @ReadOnlyComposable
        get() = LocalOrchColors.current
}

@Composable
fun OrchTheme(
    content: @Composable () -> Unit
) {
    val adaptiveInfo = rememberOrchAdaptiveInfo()
    val extendedColors = remember { OrchExtendedColors() }
    CompositionLocalProvider(
        LocalOrchAdaptiveInfo provides adaptiveInfo,
        LocalOrchColors provides extendedColors
    ) {
        MaterialTheme(
            colorScheme = OrchColorScheme,
            typography = Typography,
            shapes = OrchShapes,
            content = content
        )
    }
}
