package com.orch.app.ui.theme

import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color

@Immutable
data class SyntaxPalette(
    val comment: Color,
    val keyword: Color,
    val string: Color,
    val function: Color,
    val constant: Color,
    val type: Color,
    val tag: Color,
    val punctuation: Color,
)

@Immutable
data class OrchColors(
    val success: Color,
    val inlineCode: Color,
    val avatar: Color,
    val syntax: SyntaxPalette
)

internal val DarkScheme = darkColorScheme(
    primary = Color(0xFFFC461A),
    onPrimary = Color(0xFF190A04),
    primaryContainer = Color(0xFF2E1810),
    onPrimaryContainer = Color(0xFFFF8462),
    inversePrimary = Color(0xFFBF350B),
    secondary = Color(0xFFFF8462),
    onSecondary = Color(0xFF0E0D0C),
    secondaryContainer = Color(0xFF24211F),
    onSecondaryContainer = Color(0xFFF6F3F0),
    tertiary = Color(0xFF46D486),
    onTertiary = Color(0xFF0E0D0C),
    tertiaryContainer = Color(0xFF24211F),
    onTertiaryContainer = Color(0xFF46D486),
    surface = Color(0xFF0E0D0C),
    onSurface = Color(0xFFF6F3F0),
    onSurfaceVariant = Color(0xFFADA6A1),
    surfaceTint = Color(0xFFFC461A),
    inverseSurface = Color(0xFFF6F3F0),
    inverseOnSurface = Color(0xFF0E0D0C),
    error = Color(0xFFFF5C78),
    onError = Color(0xFF2B0A11),
    errorContainer = Color(0xFF331519),
    onErrorContainer = Color(0xFFFF5C78),
    outline = Color(0xFF3E3936),
    outlineVariant = Color(0xFF24211F),
    scrim = Color(0x9E000000),
    surfaceBright = Color(0xFF24211F),
    surfaceContainer = Color(0xFF191715),
    surfaceContainerHigh = Color(0xFF24211F),
    surfaceContainerHighest = Color(0xFF2F2B29),
    surfaceContainerLow = Color(0xFF171513),
    surfaceContainerLowest = Color(0xFF0E0D0C),
    surfaceDim = Color(0xFF0E0D0C),
)

internal val DarkOrchColors = OrchColors(
    success = Color(0xFF46D486),
    inlineCode = Color(0xFFFFB59B),
    avatar = Color(0xFF3E6E68),
    syntax = SyntaxPalette(
        comment = Color(0xFFADA6A1),
        keyword = Color(0xFFFF9F80),
        string = Color(0xFFA9DDB0),
        function = Color(0xFF93C8FF),
        constant = Color(0xFFCDB2FF),
        type = Color(0xFFF2C56B),
        tag = Color(0xFF7EE7B8),
        punctuation = Color(0xFFB5ADA7),
    ),
)

internal val LightScheme = lightColorScheme(
    primary = Color(0xFFBF350B),
    onPrimary = Color(0xFFFFFFFF),
    primaryContainer = Color(0xFFFCE6DD),
    onPrimaryContainer = Color(0xFFA52A06),
    inversePrimary = Color(0xFFFF8462),
    secondary = Color(0xFFCC3A0E),
    onSecondary = Color(0xFFFBF9F7),
    secondaryContainer = Color(0xFFE6E1DC),
    onSecondaryContainer = Color(0xFF1C1715),
    tertiary = Color(0xFF096D3E),
    onTertiary = Color(0xFFFBF9F7),
    tertiaryContainer = Color(0xFFE6E1DC),
    onTertiaryContainer = Color(0xFF096D3E),
    surface = Color(0xFFFBF9F7),
    onSurface = Color(0xFF1C1715),
    onSurfaceVariant = Color(0xFF6B625C),
    surfaceTint = Color(0xFFBF350B),
    inverseSurface = Color(0xFF1C1715),
    inverseOnSurface = Color(0xFFFBF9F7),
    error = Color(0xFFD3264E),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFBE3E8),
    onErrorContainer = Color(0xFFB3163D),
    outline = Color(0xFFC7BFB8),
    outlineVariant = Color(0xFFE6E1DC),
    scrim = Color(0x5C1C1715),
    surfaceBright = Color(0xFFFFFFFF),
    surfaceContainer = Color(0xFFF0ECE8),
    surfaceContainerHigh = Color(0xFFE6E1DC),
    surfaceContainerHighest = Color(0xFFDBD4CE),
    surfaceContainerLow = Color(0xFFFFFFFF),
    surfaceContainerLowest = Color(0xFFFBF9F7),
    surfaceDim = Color(0xFFF0ECE8),
)

internal val LightOrchColors = OrchColors(
    success = Color(0xFF096D3E),
    inlineCode = Color(0xFFB33D14),
    avatar = Color(0xFF3E6E68),
    syntax = SyntaxPalette(
        comment = Color(0xFF6B625C),
        keyword = Color(0xFFC2410C),
        string = Color(0xFF167A3E),
        function = Color(0xFF1F55C9),
        constant = Color(0xFF7442D6),
        type = Color(0xFF9A5A00),
        tag = Color(0xFF0F7B6C),
        punctuation = Color(0xFF6B625C),
    ),
)

val TerminalBackground = Color(0xFF0B0A09)
val TerminalForeground = Color(0xFFEDE8E4)

val OfficeWord = Color(0xFF2F6FD1)
val OfficeExcel = Color(0xFF1D8A4F)
val OfficePowerPoint = Color(0xFFD0532F)
