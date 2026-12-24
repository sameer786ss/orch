package com.orch.app.ui.theme

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialExpressiveTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.MotionScheme
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfoV2
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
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

private val LocalOrchColors = staticCompositionLocalOf<OrchColors> { error("OrchTheme is required") }

object OrchTheme {
    val colors: OrchColors
        @Composable
        @ReadOnlyComposable
        get() = LocalOrchColors.current
}

object OrchDimens {
    val ContentMaxWidth = 720.dp
    val SupportingPaneWidth = 400.dp
    val DockGutter = 10.dp
    val DockPadding = PaddingValues(start = DockGutter, end = DockGutter, top = 6.dp, bottom = 4.dp)
    val DockMaxWidth = ContentMaxWidth + DockGutter * 2
    val ListBottom = 12.dp
    val PageGutter = 20.dp
    val RowGutter = 22.dp
    val GroupGutter = 16.dp
}

object OrchShapes {
    val Sheet = RoundedCornerShape(topStart = 32.dp, topEnd = 32.dp)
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

@Composable
fun OrchTheme(
    darkTheme: Boolean,
    content: @Composable () -> Unit
) {
    val colors = if (darkTheme) DarkOrchColors else LightOrchColors
    val colorScheme = if (darkTheme) DarkScheme else LightScheme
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

@Composable
fun OrchDarkColorsOverlay(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalOrchColors provides DarkOrchColors) {
        MaterialTheme(
            colorScheme = DarkScheme,
            content = content
        )
    }
}
