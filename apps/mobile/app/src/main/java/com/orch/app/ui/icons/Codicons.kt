package com.orch.app.ui.icons

import androidx.annotation.DrawableRes
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.PlatformTextStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.composables.icons.codicons.R as CodiconR
import com.orch.app.ui.theme.CodiconFontFamily

/**
 * Official VS Code Codicons drawable references from `com.composables:icons-codicons-android`.
 */
object Codicons {
    @DrawableRes val Add: Int = CodiconR.drawable.codicons_ic_add
    @DrawableRes val ArrowDown: Int = CodiconR.drawable.codicons_ic_arrow_down
    @DrawableRes val ArrowLeft: Int = CodiconR.drawable.codicons_ic_arrow_left
    @DrawableRes val ArrowUp: Int = CodiconR.drawable.codicons_ic_arrow_up
    @DrawableRes val Attach: Int = CodiconR.drawable.codicons_ic_attach
    @DrawableRes val Book: Int = CodiconR.drawable.codicons_ic_book
    @DrawableRes val Check: Int = CodiconR.drawable.codicons_ic_check
    @DrawableRes val ChevronDown: Int = CodiconR.drawable.codicons_ic_chevron_down
    @DrawableRes val ChevronRight: Int = CodiconR.drawable.codicons_ic_chevron_right
    @DrawableRes val Chip: Int = CodiconR.drawable.codicons_ic_chip
    @DrawableRes val ClearAll: Int = CodiconR.drawable.codicons_ic_clear_all
    @DrawableRes val Close: Int = CodiconR.drawable.codicons_ic_close
    @DrawableRes val Copy: Int = CodiconR.drawable.codicons_ic_copy
    @DrawableRes val Download: Int = CodiconR.drawable.codicons_ic_download
    @DrawableRes val Extensions: Int = CodiconR.drawable.codicons_ic_extensions
    @DrawableRes val File: Int = CodiconR.drawable.codicons_ic_file
    @DrawableRes val FileMedia: Int = CodiconR.drawable.codicons_ic_file_media
    @DrawableRes val FileText: Int = CodiconR.drawable.codicons_ic_file_text
    @DrawableRes val Flame: Int = CodiconR.drawable.codicons_ic_flame
    @DrawableRes val Folder: Int = CodiconR.drawable.codicons_ic_folder
    @DrawableRes val FolderOpened: Int = CodiconR.drawable.codicons_ic_folder_opened
    @DrawableRes val Globe: Int = CodiconR.drawable.codicons_ic_globe
    @DrawableRes val Graph: Int = CodiconR.drawable.codicons_ic_graph
    @DrawableRes val Menu: Int = CodiconR.drawable.codicons_ic_menu
    @DrawableRes val Mic: Int = CodiconR.drawable.codicons_ic_mic
    @DrawableRes val NewFolder: Int = CodiconR.drawable.codicons_ic_new_folder
    @DrawableRes val Newline: Int = CodiconR.drawable.codicons_ic_newline
    @DrawableRes val PrimitiveSquare: Int = CodiconR.drawable.codicons_ic_primitive_square
    @DrawableRes val Refresh: Int = CodiconR.drawable.codicons_ic_refresh
    @DrawableRes val Search: Int = CodiconR.drawable.codicons_ic_search
    @DrawableRes val SignOut: Int = CodiconR.drawable.codicons_ic_sign_out
    @DrawableRes val Table: Int = CodiconR.drawable.codicons_ic_table
    @DrawableRes val Terminal: Int = CodiconR.drawable.codicons_ic_terminal
    @DrawableRes val Trash: Int = CodiconR.drawable.codicons_ic_trash
    @DrawableRes val Warning: Int = CodiconR.drawable.codicons_ic_warning
}

@Composable
fun Codicon(
    @DrawableRes resId: Int,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalContentColor.current
) {
    Icon(
        painter = painterResource(resId),
        contentDescription = contentDescription,
        tint = tint,
        modifier = modifier.size(size)
    )
}

@Composable
fun CodiconGlyph(
    glyph: Char,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    size: TextUnit = 18.sp,
    tint: Color = LocalContentColor.current
) {
    val semanticsModifier = if (contentDescription != null) {
        modifier.semantics {
            this.contentDescription = contentDescription
            this.role = Role.Image
        }
    } else {
        modifier.clearAndSetSemantics {}
    }
    Text(
        text = glyph.toString(),
        color = tint,
        style = TextStyle(
            fontFamily = CodiconFontFamily,
            fontSize = size,
            lineHeight = size,
            platformStyle = PlatformTextStyle(includeFontPadding = false)
        ),
        softWrap = false,
        maxLines = 1,
        modifier = semanticsModifier
    )
}
