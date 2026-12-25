package com.orch.app.ui.sheets

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import uniffi.orch_protocol.ModelModalitiesDto

@Composable
fun AttachmentSheet(
    connectedConnectors: List<String>,
    toolsEnabled: Boolean,
    modalities: ModelModalitiesDto,
    onPickImages: () -> Unit,
    onPickFiles: () -> Unit,
    onMentionFile: () -> Unit,
    onOpenFiles: () -> Unit,
    onOpenTerminal: () -> Unit,
    onOpenConnectors: () -> Unit,
    onDismiss: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val summary = connectorSummary(connectedConnectors)
    OrchSheet(onDismiss = onDismiss) { actions ->
        OrchSheetHeader(title = stringResource(R.string.add_to_run), onClose = actions.close)
        Column(Modifier.verticalScroll(rememberScrollState())) {
            Row(
                horizontalArrangement = Arrangement.SpaceAround,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = OrchDimens.PageGutter, end = OrchDimens.PageGutter, top = 8.dp, bottom = 14.dp)
            ) {
                SourceTarget(
                    glyph = Symbols.PhotoLibrary,
                    label = "Photos",
                    enabled = modalities.image,
                    onClick = { actions.finish(onPickImages) }
                )
                SourceTarget(glyph = Symbols.Description, label = stringResource(R.string.files), onClick = { actions.finish(onPickFiles) })
                SourceTarget(glyph = Symbols.AlternateEmail, label = "Mention file", onClick = { actions.finish(onMentionFile) })
            }
            Column(
                verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = OrchDimens.GroupGutter)
            ) {
                SegmentedListItem(
                    onClick = { actions.finish(onOpenFiles) },
                    enabled = toolsEnabled,
                    shapes = ListItemDefaults.segmentedShapes(0, 3),
                    leadingContent = {
                        Symbol(glyph = Symbols.FolderOpen, contentDescription = null, size = 22.dp, tint = scheme.onSurfaceVariant)
                    },
                    trailingContent = {
                        Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = scheme.onSurfaceVariant, autoMirror = true)
                    },
                ) {
                    Text(text = "Workspace files", style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
                }
                SegmentedListItem(
                    onClick = { actions.finish(onOpenTerminal) },
                    enabled = toolsEnabled,
                    shapes = ListItemDefaults.segmentedShapes(1, 3),
                    leadingContent = {
                        Symbol(glyph = Symbols.Terminal, contentDescription = null, size = 22.dp, tint = scheme.onSurfaceVariant)
                    },
                    trailingContent = {
                        Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = scheme.onSurfaceVariant, autoMirror = true)
                    },
                ) {
                    Text(text = stringResource(R.string.terminal), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
                }
                SegmentedListItem(
                    onClick = { actions.finish(onOpenConnectors) },
                    shapes = ListItemDefaults.segmentedShapes(2, 3),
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
                                    color = scheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = scheme.onSurfaceVariant, autoMirror = true)
                        }
                    },
                ) {
                    Text(text = stringResource(R.string.connectors), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
                }
            }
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
private fun RowScope.SourceTarget(
    glyph: String,
    label: String,
    enabled: Boolean = true,
    onClick: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
        modifier = Modifier.weight(1f)
    ) {
        FilledTonalIconButton(
            onClick = onClick,
            enabled = enabled,
            shapes = IconButtonDefaults.shapes(),
            modifier = Modifier.size(64.dp)
        ) {
            Symbol(glyph = glyph, contentDescription = label, size = 26.dp)
        }
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = if (enabled) scheme.onSurface else scheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = Modifier.clearAndSetSemantics {}
        )
    }
}
