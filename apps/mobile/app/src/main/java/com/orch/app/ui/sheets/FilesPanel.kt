package com.orch.app.ui.sheets

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import com.orch.app.ui.components.OrchIconButton
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.ListItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.data.clientNormalizeWorkspacePath
import com.orch.app.data.normalizeWorkspaceUri
import com.orch.app.ui.FilesUi
import com.orch.app.ui.chat.label
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchSearchField
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.isScratchWorkspace
import com.orch.app.ui.theme.OrchDimens

@Composable
fun FilesPanelContent(
    workspaceLabel: String,
    workspaceUri: String,
    files: FilesUi,
    changedPaths: Set<String>,
    docked: Boolean,
    onBrowse: (path: String, query: String) -> Unit,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val normalizedWorkspace = remember(workspaceUri) { normalizeWorkspaceUri(workspaceUri) }
    val sameWorkspace = normalizeWorkspaceUri(files.workspace) == normalizedWorkspace
    val searchState = key(normalizedWorkspace) {
        rememberTextFieldState(initialText = if (sameWorkspace) files.query else "")
    }
    val query by remember(searchState) { derivedStateOf { searchState.text.toString().trim() } }
    val directory = if (sameWorkspace) files.currentPath else ""
    val matches = sameWorkspace && files.query == query
    LaunchedEffect(normalizedWorkspace, query, directory, matches) {
        if (!matches) onBrowse(directory, query)
    }

    fun navigate(path: String) {
        searchState.clearText()
        onBrowse(path, "")
    }

    val segments = remember(directory) {
        directory.trim('/').split('/').filter { it.isNotEmpty() }
    }
    val subtitle = if (isScratchWorkspace(workspaceUri)) "Cloud workspace" else "$workspaceLabel · cloud sandbox"

    Column(modifier = Modifier.fillMaxWidth()) {
        OrchSheetHeader(
            title = stringResource(R.string.files),
            subtitle = subtitle,
            onClose = onDismiss
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(start = OrchDimens.PageGutter, end = OrchDimens.PageGutter, bottom = 10.dp)
        ) {
            if (segments.isNotEmpty() && query.isBlank()) {
                OrchIconButton(
                    glyph = Symbols.ArrowBack,
                    contentDescription = "Up a folder",
                    onClick = { navigate(directory.substringBeforeLast('/', "")) },
                    autoMirror = true
                )
            }
            OrchActionChip(
                label = workspaceLabel,
                current = segments.isEmpty() && query.isBlank(),
                onClick = { navigate("") }
            )
            segments.forEachIndexed { index, segment ->
                Symbol(Symbols.ChevronRight, contentDescription = null, size = 16.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant, autoMirror = true)
                OrchActionChip(
                    label = segment,
                    current = index == segments.lastIndex && query.isBlank(),
                    onClick = { navigate(segments.take(index + 1).joinToString("/")) }
                )
            }
        }
        OrchSearchField(
            state = searchState,
            placeholder = "Search files",
            modifier = Modifier.padding(start = OrchDimens.PageGutter, end = OrchDimens.PageGutter, bottom = 6.dp)
        )
        if (matches && files.treeTruncated && query.isBlank()) {
            Text(
                text = "Showing the first entries in this folder",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp)
            )
        }
        val isEmpty = if (query.isNotBlank()) files.searchEntries.isEmpty() else files.treeEntries.isEmpty()
        if (matches && !isEmpty && files.error != null) {
            OrchNotice(files.error, actionLabel = stringResource(R.string.retry), onAction = { onBrowse(directory, query) })
        }
        Box(
            modifier = Modifier.fillMaxWidth().weight(1f, fill = docked)
        ) {
            when {
                !matches || (files.loading && isEmpty) -> Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                    OrchLoader(size = 36.dp, color = scheme.primary)
                }
                files.error != null && isEmpty -> OrchEmptyState(
                    title = files.error,
                    glyph = Symbols.Warning,
                    isError = true,
                    actionLabel = stringResource(R.string.retry),
                    onAction = { onBrowse(files.currentPath, query) }
                )
                isEmpty -> OrchEmptyState(
                    title = if (query.isNotBlank()) "No files match \"$query\"" else "This folder is empty",
                    glyph = Symbols.FolderOpen
                )
                query.isNotBlank() -> LazyColumn(modifier = Modifier.fillMaxSize()) {
                    items(files.searchEntries, key = { it.path }) { entry ->
                        val name = entry.path.substringAfterLast('/').ifEmpty { entry.path }
                        FileRow(
                            name = name,
                            detail = entry.path,
                            isDir = false,
                            changed = clientNormalizeWorkspacePath(null, entry.path) in changedPaths,
                            onClick = { onOpen(entry.path) }
                        )
                    }
                }
                else -> LazyColumn(modifier = Modifier.fillMaxSize()) {
                    items(files.treeEntries, key = { "${it.isDir}:${it.path}" }) { entry ->
                        FileRow(
                            name = entry.name,
                            detail = null,
                            isDir = entry.isDir,
                            changed = !entry.isDir && clientNormalizeWorkspacePath(null, entry.path) in changedPaths,
                            onClick = {
                                if (entry.isDir) {
                                    navigate(entry.path)
                                } else {
                                    onOpen(entry.path)
                                }
                            }
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun FileRow(
    name: String,
    detail: String?,
    isDir: Boolean,
    changed: Boolean,
    onClick: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    ListItem(
        supportingContent = if (detail != null) {
            {
                Text(
                    text = detail,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.StartEllipsis
                )
            }
        } else {
            null
        },
        leadingContent = { FileIcon(name = name, isDir = isDir, size = 22.dp) },
        trailingContent = if (changed || isDir) {
            {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (changed) {
                        Text(text = "changed", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onPrimaryContainer)
                    }
                    if (isDir) {
                        Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = MaterialTheme.colorScheme.onSurfaceVariant, autoMirror = true)
                    }
                }
            }
        } else {
            null
        },
        onClick = onClick,
        modifier = Modifier.padding(horizontal = 6.dp)
    ) {
        Text(
            text = name,
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}
