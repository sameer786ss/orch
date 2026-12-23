package com.orch.app.ui.theme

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
    val isDark: Boolean,
    val background: Color,
    val container: Color,
    val containerHigh: Color,
    val containerHighest: Color,
    val outline: Color,
    val sheet: Color,
    val sheetContainer: Color,
    val menu: Color,
    val text: Color,
    val textSecondary: Color,
    val textTertiary: Color,
    val accent: Color,
    val onAccent: Color,
    val accentInk: Color,
    val accentContainer: Color,
    val success: Color,
    val error: Color,
    val onError: Color,
    val errorContainer: Color,
    val inverse: Color,
    val onInverse: Color,
    val scrim: Color,
    val inlineCode: Color,
    val avatar: Color,
    val syntax: SyntaxPalette,
)

val DarkOrchColors = OrchColors(
    isDark = true,
    background = Color(0xFF0E0D0C),
    container = Color(0xFF191715),
    containerHigh = Color(0xFF24211F),
    containerHighest = Color(0xFF2F2B29),
    outline = Color(0xFF3E3936),
    sheet = Color(0xFF171513),
    sheetContainer = Color(0xFF24211F),
    menu = Color(0xFF2D2A28),
    text = Color(0xFFF6F3F0),
    textSecondary = Color(0xFFADA6A1),
    textTertiary = Color(0xFF7A736E),
    accent = Color(0xFFFC461A),
    onAccent = Color(0xFF190A04),
    accentInk = Color(0xFFFF8462),
    accentContainer = Color(0xFF2E1810),
    success = Color(0xFF46D486),
    error = Color(0xFFFF5C78),
    onError = Color(0xFF2B0A11),
    errorContainer = Color(0xFF331519),
    inverse = Color(0xFFF6F3F0),
    onInverse = Color(0xFF0E0D0C),
    scrim = Color(0x9E000000),
    inlineCode = Color(0xFFFFB59B),
    avatar = Color(0xFF3E6E68),
    syntax = SyntaxPalette(
        comment = Color(0xFF6F6863),
        keyword = Color(0xFFFF9F80),
        string = Color(0xFFA9DDB0),
        function = Color(0xFF93C8FF),
        constant = Color(0xFFCDB2FF),
        type = Color(0xFFF2C56B),
        tag = Color(0xFF7EE7B8),
        punctuation = Color(0xFFB5ADA7),
    ),
)

val LightOrchColors = OrchColors(
    isDark = false,
    background = Color(0xFFFBF9F7),
    container = Color(0xFFF0ECE8),
    containerHigh = Color(0xFFE6E1DC),
    containerHighest = Color(0xFFDBD4CE),
    outline = Color(0xFFC7BFB8),
    sheet = Color(0xFFFFFFFF),
    sheetContainer = Color(0xFFF1EDE9),
    menu = Color(0xFFECE7E2),
    text = Color(0xFF1C1715),
    textSecondary = Color(0xFF6B625C),
    textTertiary = Color(0xFF9E958F),
    accent = Color(0xFFF2481A),
    onAccent = Color(0xFFFFFFFF),
    accentInk = Color(0xFFCC3A0E),
    accentContainer = Color(0xFFFCE6DD),
    success = Color(0xFF12894F),
    error = Color(0xFFD3264E),
    onError = Color(0xFFFFFFFF),
    errorContainer = Color(0xFFFBE3E8),
    inverse = Color(0xFF1C1715),
    onInverse = Color(0xFFFBF9F7),
    scrim = Color(0x5C1C1715),
    inlineCode = Color(0xFFB33D14),
    avatar = Color(0xFF3E6E68),
    syntax = SyntaxPalette(
        comment = Color(0xFFA2988F),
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
