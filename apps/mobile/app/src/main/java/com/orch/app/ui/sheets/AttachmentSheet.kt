package com.orch.app.ui.sheets

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.StackPosition
import com.orch.app.ui.components.stackShape
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchTheme

@Composable
fun AttachmentSheet(
    connectedConnectors: List<String>,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onMentionFile: () -> Unit,
    onOpenConnectors: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val summary = connectorSummary(connectedConnectors)
    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(title = "Add to run", onClose = onDismiss)
        Row(
            horizontalArrangement = Arrangement.SpaceAround,
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 14.dp)
        ) {
            SourceTarget(glyph = Symbols.PhotoLibrary, label = "Photos", onClick = onPickImages)
            SourceTarget(glyph = Symbols.Description, label = "Files", onClick = onPickFiles)
            SourceTarget(glyph = Symbols.AlternateEmail, label = "Mention file", onClick = onMentionFile)
        }
        ListItem(
            leadingContent = {
                Symbol(glyph = Symbols.Extension, contentDescription = null, size = 22.dp, tint = scheme.onSurfaceVariant)
            },
            trailingContent = {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (summary != null) {
                        Text(
                            text = summary,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = colors.textTertiary, autoMirror = true)
                }
            },
            colors = ListItemDefaults.colors(containerColor = colors.sheetContainer),
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .clip(stackShape(StackPosition.Single, outer = 22.dp))
                .clickable(role = Role.Button, onClick = onOpenConnectors)
        ) {
            Text(text = "Connectors", style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
        }
    }
}

private fun connectorSummary(names: List<String>): String? = when {
    names.isEmpty() -> null
    names.size <= 3 -> names.joinToString(", ")
    else -> names.take(2).joinToString(", ") + " +${names.size - 2}"
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun SourceTarget(glyph: String, label: String, onClick: () -> Unit) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.width(96.dp)
    ) {
        FilledTonalIconButton(
            onClick = onClick,
            shapes = IconButtonDefaults.shapes(
                shape = CircleShape,
                pressedShape = MaterialTheme.shapes.largeIncreased
            ),
            colors = IconButtonDefaults.filledTonalIconButtonColors(
                containerColor = colors.sheetContainer,
                contentColor = scheme.onSurface
            ),
            modifier = Modifier.size(64.dp)
        ) {
            Symbol(glyph = glyph, contentDescription = label, size = 26.dp)
        }
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = scheme.onSurface,
            textAlign = TextAlign.Center,
            maxLines = 1,
            modifier = Modifier.clearAndSetSemantics {}
        )
    }
}
