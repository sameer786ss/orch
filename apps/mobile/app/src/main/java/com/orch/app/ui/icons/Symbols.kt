package com.orch.app.ui.icons

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import com.orch.app.R

@OptIn(ExperimentalTextApi::class)
private fun symbolsFont(fill: Float) = FontFamily(
    Font(
        R.font.material_symbols_rounded,
        FontWeight.Normal,
        variationSettings = FontVariation.Settings(FontVariation.Setting("FILL", fill))
    )
)

private val OutlinedSymbols = symbolsFont(0f)
private val FilledSymbols = symbolsFont(1f)

object Symbols {
    const val Add: String = "\uE145"
    const val AlternateEmail: String = "\uE0E6"
    const val ArrowBack: String = "\uE5C4"
    const val ArrowDownward: String = "\uE5DB"
    const val ArrowUpward: String = "\uE5D8"
    const val Check: String = "\uE668"
    const val CheckCircle: String = "\uF0BE"
    const val Checklist: String = "\uE6B1"
    const val ChevronRight: String = "\uE5CC"
    const val Close: String = "\uE5CD"
    const val Cloud: String = "\uF15C"
    const val Compress: String = "\uE94D"
    const val ContentCopy: String = "\uE14D"
    const val Contrast: String = "\uEB37"
    const val DarkMode: String = "\uE51C"
    const val Delete: String = "\uE92E"
    const val DeployedCode: String = "\uF720"
    const val Description: String = "\uE873"
    const val Download: String = "\uF090"
    const val Edit: String = "\uF097"
    const val Error: String = "\uF8B6"
    const val ExpandLess: String = "\uE5CE"
    const val ExpandMore: String = "\uE5CF"
    const val Extension: String = "\uE87B"
    const val FolderOpen: String = "\uE2C8"
    const val Help: String = "\uE8FD"
    const val Info: String = "\uE88E"
    const val InkEraser: String = "\uE6D0"
    const val Language: String = "\uEA07"
    const val LightMode: String = "\uE518"
    const val Lightbulb: String = "\uE90F"
    const val Link: String = "\uE250"
    const val Logout: String = "\uE9BA"
    const val Memory: String = "\uE322"
    const val MenuBook: String = "\uEA19"
    const val Mic: String = "\uE31D"
    const val MoreHoriz: String = "\uE5D3"
    const val Notifications: String = "\uE7F5"
    const val OpenInNew: String = "\uE89E"
    const val Palette: String = "\uE40A"
    const val PhotoLibrary: String = "\uE413"
    const val PowerSettingsNew: String = "\uF8C7"
    const val RadioButtonChecked: String = "\uE837"
    const val RadioButtonUnchecked: String = "\uE836"
    const val Refresh: String = "\uE5D5"
    const val Search: String = "\uEF7A"
    const val Shield: String = "\uE9E0"
    const val Slideshow: String = "\uE41B"
    const val Stacks: String = "\uF500"
    const val Stop: String = "\uE047"
    const val Table: String = "\uF191"
    const val Terminal: String = "\uEB8E"
    const val Visibility: String = "\uE8F4"
    const val Warning: String = "\uF083"
}

@Composable
fun Symbol(
    glyph: String,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    size: Dp = 22.dp,
    tint: Color = LocalContentColor.current,
    filled: Boolean = false,
    autoMirror: Boolean = false
) {
    val iconSp = with(LocalDensity.current) { size.toSp() }
    val mirror = autoMirror && LocalLayoutDirection.current == LayoutDirection.Rtl
    val semanticsModifier = if (contentDescription != null) {
        Modifier.clearAndSetSemantics {
            this.contentDescription = contentDescription
            this.role = Role.Image
        }
    } else {
        Modifier.clearAndSetSemantics {}
    }
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .size(size)
            .then(if (mirror) Modifier.scale(scaleX = -1f, scaleY = 1f) else Modifier)
            .then(semanticsModifier)
    ) {
        BasicText(
            text = glyph,
            style = TextStyle(
                fontFamily = if (filled) FilledSymbols else OutlinedSymbols,
                fontWeight = FontWeight.Normal,
                fontStyle = FontStyle.Normal,
                fontSize = iconSp,
                lineHeight = iconSp,
                color = tint,
                textAlign = TextAlign.Center,
                platformStyle = PlatformTextStyle(includeFontPadding = false),
                lineHeightStyle = LineHeightStyle(
                    alignment = LineHeightStyle.Alignment.Center,
                    trim = LineHeightStyle.Trim.Both
                )
            ),
            maxLines = 1,
            softWrap = false,
            modifier = Modifier.wrapContentSize(unbounded = true)
        )
    }
}
