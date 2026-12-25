package com.orch.app.ui.sheets

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.SegmentedListItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.data.normalizeWorkspaceUri
import com.orch.app.ui.chat.label
import com.orch.app.ui.components.OrchRunStatusIndicator
import com.orch.app.ui.components.OrchSearchField
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.workspaces.WorkspaceGlyph
import com.orch.app.ui.workspaces.workspaceActivity
import com.orch.app.ui.workspaces.workspaceEntries
import com.orch.app.ui.workspaces.workspaceSummarySubtitle
import uniffi.orch_protocol.ThreadSummaryDto
import uniffi.orch_protocol.WorkspaceRefDto

@Composable
fun WorkspacePickerSheet(
    workspaces: List<WorkspaceRefDto>,
    sessions: List<ThreadSummaryDto>,
    selectedUri: String?,
    includeAll: Boolean,
    title: String,
    subtitle: String,
    onSelect: (String?) -> Unit,
    onNewWorkspace: () -> Unit,
    onDismiss: () -> Unit
) {
    val entries = remember(workspaces) { workspaceEntries(workspaces) }
    val activity = remember(sessions, entries) { workspaceActivity(sessions, entries) }
    val searchState = rememberTextFieldState()
    val query by remember(searchState) { derivedStateOf { searchState.text.toString().trim() } }
    val filtered = remember(entries, query) {
        if (query.isEmpty()) entries else entries.filter {
            it.label.contains(query, ignoreCase = true) || (it.repoUrl?.contains(query, ignoreCase = true) == true)
        }
    }
    val selectedKey = remember(selectedUri) { selectedUri?.let { normalizeWorkspaceUri(it) } }
    val showAll = includeAll && query.isEmpty()
    val listOffset = if (showAll) 1 else 0
    val totalCount = listOffset + filtered.size + 1
    OrchSheet(onDismiss = onDismiss) { actions ->
        OrchSheetHeader(title = title, subtitle = subtitle, onClose = actions.close)
        if (entries.size > 5) {
            OrchSearchField(
                state = searchState,
                placeholder = "Search workspaces",
                modifier = Modifier.padding(start = OrchDimens.GroupGutter, end = OrchDimens.GroupGutter, bottom = 8.dp)
            )
        }
        LazyColumn(
            verticalArrangement = Arrangement.spacedBy(ListItemDefaults.SegmentedGap),
            contentPadding = PaddingValues(horizontal = OrchDimens.GroupGutter, vertical = 2.dp),
            modifier = Modifier.weight(1f, fill = false).selectableGroup()
        ) {
            if (showAll) {
                item(key = "all") {
                    PickerRow(
                        title = "All workspaces",
                        subtitle = if (sessions.size == 1) "1 thread" else "${sessions.size} threads",
                        selected = selectedKey == null,
                        waiting = false,
                        running = false,
                        index = 0,
                        count = totalCount,
                        icon = { WorkspaceGlyph(entry = null) },
                        onClick = { actions.finish { onSelect(null) } }
                    )
                }
            }
            itemsIndexed(filtered, key = { _, entry -> entry.key }) { index, entry ->
                val stats = activity[entry.key]
                PickerRow(
                    title = entry.label,
                    subtitle = workspaceSummarySubtitle(entry, stats),
                    selected = selectedKey == entry.key || (!includeAll && selectedKey == null && entry.isDefault),
                    waiting = (stats?.waiting ?: 0) > 0,
                    running = (stats?.running ?: 0) > 0,
                    index = listOffset + index,
                    count = totalCount,
                    icon = { WorkspaceGlyph(entry = entry) },
                    onClick = { actions.finish { onSelect(entry.uri) } }
                )
            }
            item(key = "new") {
                SegmentedListItem(
                    onClick = { actions.finish(onNewWorkspace) },
                    shapes = ListItemDefaults.segmentedShapes(totalCount - 1, totalCount),
                    leadingContent = {
                        OrchTile(color = MaterialTheme.colorScheme.primaryContainer, contentColor = MaterialTheme.colorScheme.onPrimaryContainer) {
                            Symbol(Symbols.Add, contentDescription = null, size = 22.dp)
                        }
                    },
                ) {
                    Text(
                        text = stringResource(R.string.new_workspace),
                        style = OrchTextStyles.RowTitle,
                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
    }
}

@Composable
private fun PickerRow(
    title: String,
    subtitle: String,
    selected: Boolean,
    waiting: Boolean,
    running: Boolean,
    index: Int,
    count: Int,
    icon: @Composable () -> Unit,
    onClick: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    SegmentedListItem(
        selected = selected,
        onClick = onClick,
        shapes = ListItemDefaults.segmentedShapes(index, count),
        supportingContent = {
            Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
        },
        leadingContent = {
            OrchTile(color = scheme.surfaceContainerHighest) { icon() }
        },
        trailingContent = {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                OrchRunStatusIndicator(waiting = waiting, running = running)
                RadioButton(selected = selected, onClick = null)
            }
        },
    ) {
        Text(
            text = title,
            style = OrchTextStyles.RowTitle,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
