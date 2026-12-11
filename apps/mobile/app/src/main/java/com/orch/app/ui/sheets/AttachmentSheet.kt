package com.orch.app.ui.sheets

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.ui.ConnectorsUi
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchCard
import com.orch.app.ui.components.OrchIconBadge
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.connectors.formatConnectorCategory
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchPulsingDot
import com.orch.app.ui.theme.OrchSuccess

@Composable
fun AttachmentSheet(
    connectors: ConnectorsUi,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onManageConnectors: () -> Unit,
    onDismiss: () -> Unit
) {
    val connectedApps = connectors.items.filter { it.connected }

    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "Add to chat",
            onClose = onDismiss
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(OrchDimens.SectionGap),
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

            HorizontalDivider(
                thickness = 0.75.dp,
                color = OrchGlassHighlight.copy(alpha = 0.08f)
            )

            Column(verticalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        text = "Connectors",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(onClick = onManageConnectors) {
                        Text("Manage", color = MaterialTheme.colorScheme.primary)
                    }
                }

                if (connectedApps.isEmpty()) {
                    Text(
                        text = "No connected apps yet. Link Drive, Gmail, Jira, or Slack in Connectors.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant
                    )
                } else {
                    connectedApps.forEach { item ->
                        OrchCard(
                            color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f),
                            border = OrchGlass.connectedBorder()
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                OrchIconBadge(
                                    size = 38.dp,
                                    containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                                    shape = RoundedCornerShape(11.dp)
                                ) {
                                    val iconUrl = item.definition.iconUrl?.trim()?.takeIf { it.isNotEmpty() }
                                    if (iconUrl != null) {
                                        AsyncImage(
                                            model = iconUrl,
                                            contentDescription = null,
                                            contentScale = ContentScale.Fit,
                                            modifier = Modifier.size(20.dp)
                                        )
                                    } else {
                                        Codicon(
                                            glyph = Codicons.Extensions,
                                            contentDescription = null,
                                            tint = OrchGlassHighlight.copy(alpha = 0.78f),
                                            size = 18.dp
                                        )
                                    }
                                }
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = item.definition.name,
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = MaterialTheme.colorScheme.onSurface
                                    )
                                    if (item.definition.category.isNotBlank()) {
                                        Text(
                                            text = formatConnectorCategory(item.definition.category),
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    modifier = Modifier
                                        .clip(CircleShape)
                                        .background(OrchSuccess.copy(alpha = 0.14f))
                                        .border(BorderStroke(1.dp, OrchSuccess.copy(alpha = 0.28f)), CircleShape)
                                        .padding(horizontal = 9.dp, vertical = 4.dp)
                                ) {
                                    OrchPulsingDot(color = OrchSuccess, size = 6.dp)
                                    Text(
                                        text = "Connected",
                                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                                        color = OrchSuccess
                                    )
                                }
                            }
                        }
                    }
                }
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
        border = OrchGlass.specularBorder(topAlpha = 0.20f, bottomAlpha = 0.05f),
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
