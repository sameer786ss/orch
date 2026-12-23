package com.orch.app.ui.theme

import androidx.compose.material3.Typography
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import com.orch.app.R

private const val DisplayWidth = 108f

@OptIn(ExperimentalTextApi::class)
private fun monaSans(weight: Int) = Font(
    R.font.mona_sans,
    FontWeight(weight),
    variationSettings = FontVariation.Settings(FontVariation.weight(weight))
)

@OptIn(ExperimentalTextApi::class)
private fun hubotSans(weight: Int) = Font(
    R.font.hubot_sans,
    FontWeight(weight),
    variationSettings = FontVariation.Settings(
        FontVariation.weight(weight),
        FontVariation.width(DisplayWidth)
    )
)

val MonaSans = FontFamily(
    monaSans(400),
    monaSans(500),
    monaSans(600),
    monaSans(700)
)

val HubotSans = FontFamily(
    hubotSans(600),
    hubotSans(700),
    hubotSans(800)
)

val MonaspaceNeon = FontFamily(
    Font(R.font.monaspace_neon_regular, FontWeight.Normal),
    Font(R.font.monaspace_neon_semibold, FontWeight.SemiBold)
)

val OrchTypography = Typography(
    displayMedium = TextStyle(
        fontFamily = HubotSans,
        fontWeight = FontWeight(800),
        fontSize = 40.sp,
        lineHeight = 43.sp,
        letterSpacing = (-1.2).sp
    ),
    displaySmall = TextStyle(
        fontFamily = HubotSans,
        fontWeight = FontWeight(700),
        fontSize = 30.sp,
        lineHeight = 36.sp,
        letterSpacing = (-0.6).sp
    ),
    headlineLarge = TextStyle(
        fontFamily = HubotSans,
        fontWeight = FontWeight(700),
        fontSize = 32.sp,
        lineHeight = 36.sp,
        letterSpacing = (-0.64).sp
    ),
    headlineMedium = TextStyle(
        fontFamily = HubotSans,
        fontWeight = FontWeight(700),
        fontSize = 26.sp,
        lineHeight = 32.sp,
        letterSpacing = (-0.4).sp
    ),
    headlineSmall = TextStyle(
        fontFamily = HubotSans,
        fontWeight = FontWeight(700),
        fontSize = 22.sp,
        lineHeight = 28.sp,
        letterSpacing = (-0.22).sp
    ),
    titleLarge = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
        letterSpacing = 0.sp
    ),
    titleMedium = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.5.sp,
        lineHeight = 22.sp,
        letterSpacing = 0.sp
    ),
    titleSmall = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        lineHeight = 21.sp,
        letterSpacing = 0.sp
    ),
    bodyLarge = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.Normal,
        fontSize = 16.sp,
        lineHeight = 24.sp,
        letterSpacing = 0.sp
    ),
    bodyMedium = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.Normal,
        fontSize = 15.sp,
        lineHeight = 22.sp,
        letterSpacing = 0.sp
    ),
    bodySmall = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.Normal,
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
        letterSpacing = 0.sp
    ),
    labelLarge = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.SemiBold,
        fontSize = 15.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.sp
    ),
    labelMedium = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.Medium,
        fontSize = 13.5.sp,
        lineHeight = 18.sp,
        letterSpacing = 0.sp
    ),
    labelSmall = TextStyle(
        fontFamily = MonaSans,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        letterSpacing = 0.sp
    )
)

val CodeTextStyle = TextStyle(
    fontFamily = MonaspaceNeon,
    fontWeight = FontWeight.Normal,
    fontSize = 12.5.sp,
    lineHeight = 20.sp,
    letterSpacing = 0.sp
)

object OrchTextStyles {
    val Status = OrchTypography.bodyMedium.copy(
        fontWeight = FontWeight.Medium,
        fontFeatureSettings = "tnum"
    )
    val StatusPlain = OrchTypography.bodyMedium.copy(fontWeight = FontWeight.Medium)
    val RowTitle = OrchTypography.titleMedium.copy(fontWeight = FontWeight.Medium)
    val SectionLabel = OrchTypography.labelMedium.copy(fontWeight = FontWeight.SemiBold)
    val MetaTabular = OrchTypography.labelMedium.copy(fontFeatureSettings = "tnum")
    val LabelSmallTabular = OrchTypography.labelSmall.copy(fontFeatureSettings = "tnum")
    val CodeTabular = CodeTextStyle.copy(fontFeatureSettings = "tnum")
    val CodeSmall = CodeTextStyle.copy(fontSize = 12.sp, lineHeight = 18.sp)
    val CodeDense = CodeTextStyle.copy(fontSize = 12.sp, lineHeight = 18.sp)
    val KeyLabel = CodeTextStyle.copy(fontWeight = FontWeight.SemiBold, fontSize = 12.5.sp)
}
