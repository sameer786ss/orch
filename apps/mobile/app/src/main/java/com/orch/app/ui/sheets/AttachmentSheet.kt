package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchTheme

@Composable
fun AttachmentSheet(
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "Add to chat",
            onClose = onDismiss
        )
        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(OrchDimens.ScreenPadding)
        ) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(IntrinsicSize.Max)
            ) {
                AttachmentSourceTile(
                    title = "Photos",
                    subtitle = "Images & screenshots",
                    icon = Codicons.FileMedia,
                    onClick = onPickImages,
                    modifier = Modifier.weight(1f).fillMaxHeight()
                )
                AttachmentSourceTile(
                    title = "Files",
                    subtitle = "Docs & code",
                    icon = Codicons.FileText,
                    onClick = onPickFiles,
                    modifier = Modifier.weight(1f).fillMaxHeight()
                )
            }
        }
    }
}

@Composable
private fun AttachmentSourceTile(
    title: String,
    subtitle: String,
    icon: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    Surface(
        onClick = onClick,
        shape = MaterialTheme.shapes.large,
        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.76f),
        border = OrchGlass.CardBorder,
        modifier = modifier
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
            modifier = Modifier.padding(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV)
        ) {
            Codicon(
                glyph = icon,
                contentDescription = null,
                size = 20.dp,
                tint = OrchTheme.colors.glassHighlight
            )
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}
