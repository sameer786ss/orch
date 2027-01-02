package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.ui.chat.label
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchSegmentedControl
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.data.formatTokens
import com.orch.app.ui.icons.ModelLogo
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.model.ModelOptionDto
import com.orch.app.model.ThinkingLevel

@Composable
fun ModelSheet(
    models: List<ModelOptionDto>,
    selectedId: String,
    thinkingEffort: ThinkingLevel,
    onSelectModel: (String) -> Unit,
    onSelectThinkingEffort: (ThinkingLevel) -> Unit,
    onDismiss: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val selectedModel = models.firstOrNull { it.id == selectedId }
    OrchSheet(onDismiss = onDismiss) { actions ->
        OrchSheetHeader(title = "Model", subtitle = "Applies from your next message", onClose = actions.close)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 12.dp)
        ) {
            if (models.isEmpty()) {
                OrchEmptyState(title = "No models available", glyph = Symbols.Memory)
            }
            Column(
                verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap),
                modifier = Modifier
                    .padding(horizontal = OrchDimens.GroupGutter)
                    .selectableGroup()
            ) {
                models.forEachIndexed { index, model ->
                    val isSelected = model.id == selectedId
                    SegmentedListItem(
                        selected = isSelected,
                        onClick = { onSelectModel(model.id) },
                        shapes = ListItemDefaults.segmentedShapes(index, models.size),
                        leadingContent = {
                            ModelLogo(
                                modelId = model.id,
                                provider = model.provider,
                                size = 22.dp,
                                tint = if (isSelected) scheme.primary else scheme.onSurfaceVariant
                            )
                        },
                        supportingContent = if (model.contextWindow > 0L) {
                            {
                                Text(
                                    text = "${formatTokens(model.contextWindow)} context",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = scheme.onSurfaceVariant,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        } else {
                            null
                        },
                        trailingContent = {
                            RadioButton(selected = isSelected, onClick = null)
                        },
                    ) {
                        Text(text = model.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            if (selectedModel != null && selectedModel.thinkingLevels.size > 1) {
                Column(modifier = Modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 10.dp)) {
                    Text(text = "Thinking effort", style = MaterialTheme.typography.titleMedium, color = scheme.onSurface)
                    Text(
                        text = "How long Orch thinks before it acts",
                        style = MaterialTheme.typography.bodySmall,
                        color = scheme.onSurfaceVariant
                    )
                }
                OrchSegmentedControl(
                    options = selectedModel.thinkingLevels,
                    selected = thinkingEffort,
                    label = { it.label() },
                    onSelect = onSelectThinkingEffort,
                    modifier = Modifier.padding(horizontal = OrchDimens.PageGutter)
                )
            }
        }
    }
}
