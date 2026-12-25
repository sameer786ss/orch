package com.orch.app.ui.sheets

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.data.normalizeWorkspaceUri
import com.orch.app.ui.ToolRulesUi
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.workspaces.findEntry
import com.orch.app.ui.workspaces.workspaceEntries
import uniffi.orch_protocol.ToolPolicyDto
import uniffi.orch_protocol.WorkspaceRefDto

private data class WorkspacePolicyGroup(
    val key: String,
    val label: String,
    val policies: List<ToolPolicyDto>
)

@Composable
fun ToolRulesSheet(
    toolRules: ToolRulesUi,
    workspaces: List<WorkspaceRefDto>,
    onRetry: () -> Unit,
    onDeletePolicy: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val entries = remember(workspaces) { workspaceEntries(workspaces) }
    val groups = remember(toolRules.policies, entries) {
        toolRules.policies
            .groupBy { normalizeWorkspaceUri(it.workspaceUri) }
            .map { (key, policies) ->
                val label = entries.findEntry(key)?.label ?: key.ifBlank { "Workspace" }
                WorkspacePolicyGroup(key = key, label = label, policies = policies)
            }
            .sortedBy { it.label.lowercase() }
    }
    OrchSheet(onDismiss = onDismiss) { actions ->
        OrchSheetHeader(
            title = "Tool rules",
            subtitle = "Commands always allowed in each workspace",
            onClose = actions.close
        )
        toolRules.error?.takeIf { toolRules.policies.isNotEmpty() }?.let { message ->
            OrchNotice(
                text = message,
                isError = true,
                actionLabel = stringResource(R.string.retry),
                onAction = onRetry,
                modifier = Modifier.padding(horizontal = OrchDimens.GroupGutter, vertical = 4.dp)
            )
        }
        when {
            toolRules.loading && toolRules.policies.isEmpty() -> {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(180.dp)
                ) {
                    OrchLoader(size = 32.dp)
                }
            }
            toolRules.error != null && toolRules.policies.isEmpty() -> {
                OrchEmptyState(
                    title = "Couldn't load tool rules",
                    body = toolRules.error,
                    glyph = Symbols.Warning,
                    isError = true,
                    actionLabel = stringResource(R.string.retry),
                    onAction = onRetry
                )
            }
            groups.isEmpty() -> {
                OrchEmptyState(
                    title = "No saved tool rules",
                    body = "Commands you choose to always allow will appear here.",
                    glyph = Symbols.Shield
                )
            }
            else -> {
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap),
                    contentPadding = PaddingValues(horizontal = OrchDimens.GroupGutter, vertical = 8.dp),
                    modifier = Modifier.weight(1f, fill = false)
                ) {
                    groups.forEach { group ->
                        item(key = "header:${group.key}") {
                            OrchSectionLabel(
                                text = group.label,
                                modifier = Modifier.padding(top = 6.dp, bottom = 2.dp)
                            )
                        }
                        itemsIndexed(group.policies, key = { _, policy -> policy.id }) { index, policy ->
                            val deleting = policy.id in toolRules.deletingIds
                            val isWildcard = policy.pattern.trim() == "*"
                            SegmentedListItem(
                                onClick = {},
                                enabled = false,
                                shapes = ListItemDefaults.segmentedShapes(index, group.policies.size),
                                supportingContent = if (isWildcard) {
                                    {
                                        Text(
                                            text = "All commands in this workspace",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant
                                        )
                                    }
                                } else {
                                    null
                                },
                                trailingContent = {
                                    if (deleting) {
                                        Box(
                                            contentAlignment = Alignment.Center,
                                            modifier = Modifier.size(40.dp)
                                        ) {
                                            OrchLoader(size = 18.dp)
                                        }
                                    } else {
                                        OrchIconButton(
                                            glyph = Symbols.Delete,
                                            contentDescription = "Remove rule",
                                            onClick = { onDeletePolicy(policy.id) }
                                        )
                                    }
                                }
                            ) {
                                Text(
                                    text = if (isWildcard) "All commands (*)" else policy.pattern,
                                    style = if (isWildcard) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
