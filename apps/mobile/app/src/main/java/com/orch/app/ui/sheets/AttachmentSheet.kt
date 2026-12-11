package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchIconBadge
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight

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
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                AttachmentSourceTile(
                    title = "Photos",
                    subtitle = "Images & screenshots",
                    icon = Codicons.FileMedia,
                    onClick = onPickImages,
                    modifier = Modifier.weight(1f)
                )
                AttachmentSourceTile(
                    title = "Files",
                    subtitle = "Docs & code",
                    icon = Codicons.FileText,
                    onClick = onPickFiles,
                    modifier = Modifier.weight(1f)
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
        shape = RoundedCornerShape(18.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.80f),
        border = OrchGlass.cardBorder(),
        modifier = modifier
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.padding(14.dp)
        ) {
            OrchIconBadge(
                size = 38.dp,
                containerColor = MaterialTheme.colorScheme.surfaceVariant,
                shape = RoundedCornerShape(11.dp)
            ) {
                Codicon(
                    glyph = icon,
                    contentDescription = null,
                    size = 18.dp,
                    tint = OrchGlassHighlight
                )
            }
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface
                )
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant
                )
            }
        }
    }
}
