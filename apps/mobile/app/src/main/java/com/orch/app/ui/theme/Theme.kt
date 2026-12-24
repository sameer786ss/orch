package com.orch.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.window.core.layout.WindowSizeClass

enum class ThemeMode(val key: String, val label: String) {
    System("system", "System"),
    Light("light", "Light"),
    Dark("dark", "Dark");

    companion object {
        fun fromKey(key: String?): ThemeMode = entries.firstOrNull { it.key == key } ?: System
    }
}

@Immutable
data class OrchAdaptiveInfo(
    val isExpandedLayout: Boolean = false,
)

val LocalOrchAdaptiveInfo = staticCompositionLocalOf { OrchAdaptiveInfo() }

val LocalOrchColors = staticCompositionLocalOf { DarkOrchColors }

object OrchTheme {
    val colors: OrchColors
        @Composable
        @ReadOnlyComposable
        get() = LocalOrchColors.current
}

object OrchDimens {
    val ContentMaxWidth = 720.dp
    val SupportingPaneWidth = 400.dp
    val BarHeight = 60.dp
}

object OrchShapes {
    val Sheet = RoundedCornerShape(topStart = 32.dp, topEnd = 32.dp)
    val Menu = RoundedCornerShape(24.dp)
    val SegmentOuter = 28.dp
    val SegmentInner = 8.dp
}

@Composable
private fun rememberOrchAdaptiveInfo(): OrchAdaptiveInfo {
    val sizeClass = currentWindowAdaptiveInfoV2().windowSizeClass
    val isExpandedWidth = sizeClass.isWidthAtLeastBreakpoint(WindowSizeClass.WIDTH_DP_EXPANDED_LOWER_BOUND)
    val isMediumOrTallerHeight = sizeClass.isHeightAtLeastBreakpoint(WindowSizeClass.HEIGHT_DP_MEDIUM_LOWER_BOUND)
    return remember(isExpandedWidth, isMediumOrTallerHeight) {
        OrchAdaptiveInfo(
            isExpandedLayout = isExpandedWidth && isMediumOrTallerHeight,
        )
    }
}

private val OrchMaterialShapes = androidx.compose.material3.Shapes(
    extraSmall = RoundedCornerShape(6.dp),
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(14.dp),
    large = RoundedCornerShape(18.dp),
    extraLarge = RoundedCornerShape(28.dp),
    largeIncreased = RoundedCornerShape(22.dp),
    extraLargeIncreased = RoundedCornerShape(32.dp),
    extraExtraLarge = RoundedCornerShape(48.dp)
)

private fun OrchColors.toColorScheme(darkTheme: Boolean): ColorScheme = if (darkTheme) {
    darkColorScheme(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = accentContainer,
        onPrimaryContainer = accentInk,
        inversePrimary = accentInk,
        secondary = text,
        onSecondary = background,
        secondaryContainer = containerHigh,
        onSecondaryContainer = text,
        tertiary = success,
        onTertiary = background,
        tertiaryContainer = containerHigh,
        onTertiaryContainer = success,
        background = background,
        onBackground = text,
        surface = background,
        onSurface = text,
        surfaceVariant = container,
        onSurfaceVariant = textSecondary,
        surfaceTint = Color.Transparent,
        inverseSurface = inverse,
        inverseOnSurface = onInverse,
        error = error,
        onError = onError,
        errorContainer = errorContainer,
        onErrorContainer = error,
        outline = outline,
        outlineVariant = containerHigh,
        scrim = scrim,
        surfaceBright = containerHigh,
        surfaceContainer = container,
        surfaceContainerHigh = containerHigh,
        surfaceContainerHighest = containerHighest,
        surfaceContainerLow = sheet,
        surfaceContainerLowest = background,
        surfaceDim = background
    )
} else {
    lightColorScheme(
        primary = accent,
        onPrimary = onAccent,
        primaryContainer = accentContainer,
        onPrimaryContainer = accentInk,
        inversePrimary = accentInk,
        secondary = text,
        onSecondary = background,
        secondaryContainer = containerHigh,
        onSecondaryContainer = text,
        tertiary = success,
        onTertiary = background,
        tertiaryContainer = containerHigh,
        onTertiaryContainer = success,
        background = background,
        onBackground = text,
        surface = background,
        onSurface = text,
        surfaceVariant = container,
        onSurfaceVariant = textSecondary,
        surfaceTint = Color.Transparent,
        inverseSurface = inverse,
        inverseOnSurface = onInverse,
        error = error,
        onError = onError,
        errorContainer = errorContainer,
        onErrorContainer = error,
        outline = outline,
        outlineVariant = containerHigh,
        scrim = scrim,
        surfaceBright = sheet,
        surfaceContainer = container,
        surfaceContainerHigh = containerHigh,
        surfaceContainerHighest = containerHighest,
        surfaceContainerLow = sheet,
        surfaceContainerLowest = background,
        surfaceDim = container
    )
}

@Composable
fun OrchTheme(
    darkTheme: Boolean,
    content: @Composable () -> Unit
) {
    val colors = if (darkTheme) DarkOrchColors else LightOrchColors
    val colorScheme = remember(colors, darkTheme) { colors.toColorScheme(darkTheme) }
    val adaptiveInfo = rememberOrchAdaptiveInfo()
    CompositionLocalProvider(
        LocalOrchAdaptiveInfo provides adaptiveInfo,
        LocalOrchColors provides colors
    ) {
        MaterialExpressiveTheme(
            colorScheme = colorScheme,
            motionScheme = MotionScheme.expressive(),
            shapes = OrchMaterialShapes,
            typography = OrchTypography,
            content = content
        )
    }
}

/**
 * Lightweight color-scheme override for forced-dark surfaces (e.g. Terminal) without
 * re-evaluating adaptive window info or re-wrapping [MaterialExpressiveTheme].
 */
@Composable
fun OrchDarkColorsOverlay(content: @Composable () -> Unit) {
    val colorScheme = remember { DarkOrchColors.toColorScheme(darkTheme = true) }
    CompositionLocalProvider(LocalOrchColors provides DarkOrchColors) {
        MaterialTheme(
            colorScheme = colorScheme,
            content = content
        )
    }
}
