package com.orch.app.ui.sheets

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedCard
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.BuildConfig
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.ui.BudgetUi
import com.orch.app.ui.FilesUi
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.components.OrchSelectableRow
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchSwipeToDeleteBox
import com.orch.app.ui.components.OrchUserAvatar
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.isScratchWorkspace
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchWarning
import kotlinx.coroutines.delay
import java.util.Locale

@Composable
fun FilesSheet(
    repoName: String,
    workspace: String,
    files: FilesUi,
    onBrowse: (path: String, query: String) -> Unit,
    onNavigateUp: () -> Unit,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit
) {
    OrchBottomSheet(onDismiss = onDismiss) {
        FilesPanelContent(
            repoName = repoName,
            workspace = workspace,
            files = files,
            docked = false,
            onBrowse = onBrowse,
            onNavigateUp = onNavigateUp,
            onOpen = onOpen,
            onDismiss = onDismiss
        )
    }
}

@Composable
fun FilesPanelContent(
    repoName: String,
    workspace: String,
    files: FilesUi,
    docked: Boolean = false,
    onBrowse: (path: String, query: String) -> Unit,
    onNavigateUp: () -> Unit,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val normalizedWorkspace = remember(workspace) { normalizeWorkspacePath(workspace) }
    val searchState = key(normalizedWorkspace) { rememberTextFieldState() }
    val query = searchState.text.toString()
    var loadedWorkspace by rememberSaveable { mutableStateOf(normalizedWorkspace) }
    var debouncingSearch by remember(normalizedWorkspace) { mutableStateOf(false) }
    val latestFiles by rememberUpdatedState(files)
    val latestOnBrowse by rememberUpdatedState(onBrowse)
    LaunchedEffect(normalizedWorkspace, query) {
        val currentFiles = latestFiles
        val currentFilesWorkspace = normalizeWorkspacePath(currentFiles.workspace)
        val workspaceChanged = loadedWorkspace != normalizedWorkspace ||
            (currentFilesWorkspace.isNotEmpty() && currentFilesWorkspace != normalizedWorkspace)
        if (loadedWorkspace != normalizedWorkspace) {
            loadedWorkspace = normalizedWorkspace
        }
        if (query.isNotEmpty()) {
            debouncingSearch = true
            delay(250)
            debouncingSearch = false
            latestOnBrowse(if (workspaceChanged) "" else currentFiles.currentPath, query)
        } else {
            debouncingSearch = false
            if (workspaceChanged || currentFilesWorkspace != normalizedWorkspace || currentFiles.treeEntries.isEmpty()) {
                latestOnBrowse(if (workspaceChanged) "" else currentFiles.currentPath, "")
            }
        }
    }

    BackHandler(enabled = files.currentPath.isNotEmpty() && query.isBlank()) {
        onNavigateUp()
    }

    val currentLocation = when {
        query.isNotBlank() -> "Searching $repoName"
        files.currentPath.isEmpty() -> repoName
        else -> "$repoName/${files.currentPath}"
    }

    Column(
        modifier = Modifier.fillMaxWidth()
    ) {
        OrchSheetHeader(
            title = "Files",
            subtitle = currentLocation,
            onClose = onDismiss
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .then(if (docked) Modifier.weight(1f) else Modifier)
                .padding(OrchDimens.ScreenPadding)
        ) {
            OrchSearchBar(
                state = searchState,
                placeholder = "Search files"
            )
            if (query.isBlank() && (files.currentPath.isNotEmpty() || files.treeTruncated)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = OrchDimens.TightGap)
                ) {
                    if (files.currentPath.isNotEmpty()) {
                        TextButton(
                            onClick = onNavigateUp,
                            shape = MaterialTheme.shapes.small,
                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 6.dp)
                        ) {
                            Codicon(
                                glyph = Codicons.ArrowLeft,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurface,
                                size = 15.dp,
                                autoMirror = true
                            )
                            Text(
                                text = "Parent folder",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.padding(start = 6.dp)
                            )
                        }
                    }
                    Spacer(Modifier.weight(1f))
                    if (files.treeTruncated) {
                        Text(
                            text = "Truncated",
                            style = MaterialTheme.typography.labelMedium,
                            color = OrchWarning
                        )
                    }
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .then(
                        if (docked) Modifier.weight(1f)
                        else Modifier.weight(1f, fill = false).heightIn(min = 220.dp, max = 440.dp)
                    )
                    .padding(top = OrchDimens.TightGap)
            ) {
                val isEmpty = if (query.isNotBlank()) files.searchEntries.isEmpty() else files.treeEntries.isEmpty()
                when {
                    files.loading || debouncingSearch -> Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.Center
                    ) { CircularProgressIndicator() }
                    files.error != null -> OrchEmptyMessage(
                        text = files.error,
                        isError = true,
                        actionLabel = "Retry",
                        onAction = { onBrowse(files.currentPath, query) }
                    )
                    isEmpty -> OrchEmptyMessage(text = if (query.isNotBlank()) "No files found" else "Empty folder")
                    query.isNotBlank() -> LazyColumn {
                        items(files.searchEntries, key = { it.path }) { entry ->
                            val fileName = entry.path.substringAfterLast('/').ifEmpty { entry.path }
                            Surface(
                                onClick = {
                                    if (!docked) onDismiss()
                                    onOpen(entry.path)
                                },
                                shape = MaterialTheme.shapes.small,
                                color = Color.Transparent,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = OrchDimens.TouchTarget)
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = OrchDimens.ItemGap, vertical = 9.dp)
                                ) {
                                    FileIcon(
                                        name = fileName,
                                        isDir = false,
                                        size = 18.dp
                                    )
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(
                                            text = fileName,
                                            style = MaterialTheme.typography.titleSmall,
                                            color = MaterialTheme.colorScheme.onSurface,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                        Text(
                                            text = entry.path,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis
                                        )
                                    }
                                }
                            }
                        }
                    }
                    else -> LazyColumn {
                        items(files.treeEntries, key = { "${it.isDir}:${it.path}" }) { entry ->
                            Surface(
                                onClick = {
                                    if (entry.isDir) {
                                        onBrowse(entry.path, "")
                                    } else {
                                        if (!docked) onDismiss()
                                        onOpen(entry.path)
                                    }
                                },
                                shape = MaterialTheme.shapes.small,
                                color = Color.Transparent,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = OrchDimens.TouchTarget)
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = OrchDimens.ItemGap, vertical = 9.dp)
                                ) {
                                    FileIcon(
                                        name = entry.name,
                                        isDir = entry.isDir,
                                        size = 18.dp
                                    )
                                    Text(
                                        text = entry.name,
                                        style = MaterialTheme.typography.titleSmall,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f)
                                    )
                                    if (entry.isDir) {
                                        Codicon(
                                            glyph = Codicons.ChevronRight,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                            size = 16.dp,
                                            autoMirror = true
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
}

@Composable
fun WorkspacePickerSheet(
    workspaces: List<WorkspaceRef>,
    activeWorkspaceUri: String?,
    deletingWorkspaceUri: String? = null,
    startsNewChat: Boolean = false,
    onSelectWorkspace: (String?) -> Unit,
    onDeleteWorkspace: (String) -> Unit,
    onNewWorkspace: () -> Unit,
    onDismiss: () -> Unit
) {
    val isDefaultSelected = isScratchWorkspace(activeWorkspaceUri)
    val normalizedActive = remember(activeWorkspaceUri) {
        activeWorkspaceUri?.let { normalizeWorkspacePath(it) }
    }
    val normalizedDeleting = remember(deletingWorkspaceUri) {
        deletingWorkspaceUri?.let { normalizeWorkspacePath(it) }
    }
    val nonDefaultWorkspaces = remember(workspaces) {
        workspaces.filterNot { isScratchWorkspace(it.workspaceUri) }
    }
    var pendingDeleteWorkspace by remember { mutableStateOf<WorkspaceRef?>(null) }

    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "Workspace",
            subtitle = if (nonDefaultWorkspaces.isNotEmpty()) {
                "Switch workspace or swipe left to delete"
            } else {
                "Switch workspace or start a new one"
            },
            onClose = onDismiss
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(OrchDimens.ScreenPadding)
        ) {
            if (startsNewChat) {
                OrchBanner(text = "Choosing another workspace starts a new chat.")
            }
            OrchSelectableRow(
                title = OrchConstants.DEFAULT_WORKSPACE_LABEL,
                subtitle = OrchConstants.CLOUD_DEFAULT_WORKSPACE,
                selected = isDefaultSelected,
                enabled = deletingWorkspaceUri == null,
                onClick = {
                    if (isDefaultSelected) onDismiss() else onSelectWorkspace(null)
                },
                leading = {
                    Codicon(
                        glyph = Codicons.Folder,
                        contentDescription = null,
                        tint = if (isDefaultSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 18.dp
                    )
                }
            )
            nonDefaultWorkspaces.forEach { ws ->
                val normUri = normalizeWorkspacePath(ws.workspaceUri)
                val selected = normUri == normalizedActive
                val deleting = normUri == normalizedDeleting
                OrchSwipeToDeleteBox(
                    enabled = deletingWorkspaceUri == null,
                    onRequestDelete = { pendingDeleteWorkspace = ws },
                    shape = MaterialTheme.shapes.medium
                ) {
                    OrchSelectableRow(
                        title = ws.label,
                        subtitle = ws.repoUrl?.takeIf { it.isNotBlank() } ?: ws.workspaceUri,
                        selected = selected,
                        enabled = deletingWorkspaceUri == null,
                        onClick = {
                            if (selected) onDismiss() else onSelectWorkspace(ws.workspaceUri)
                        },
                        leading = {
                            Codicon(
                                glyph = Codicons.Folder,
                                contentDescription = null,
                                tint = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                                size = 18.dp
                            )
                        },
                        trailing = if (deleting) {
                            {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(18.dp),
                                    strokeWidth = 2.dp,
                                    color = MaterialTheme.colorScheme.error
                                )
                            }
                        } else {
                            null
                        }
                    )
                }
            }
            Spacer(Modifier.height(4.dp))
            OrchPrimaryButton(
                text = "New workspace",
                onClick = onNewWorkspace,
                enabled = deletingWorkspaceUri == null,
                icon = Codicons.NewFolder,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }

    pendingDeleteWorkspace?.let { ws ->
        OrchAlertDialog(
            title = "Delete workspace?",
            onDismiss = { pendingDeleteWorkspace = null },
            confirmLabel = "Delete",
            destructive = true,
            onConfirm = {
                onDeleteWorkspace(ws.workspaceUri)
                pendingDeleteWorkspace = null
            }
        ) {
            Text(
                text = "This permanently deletes ${ws.label}, all its conversations, workspace policies, and its cloud sandbox. This can't be undone.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ModelSheet(
    models: List<ModelOption>,
    selectedId: String,
    thinkingEffort: ThinkingLevel,
    onSelectModel: (String) -> Unit,
    onSelectThinkingEffort: (ThinkingLevel) -> Unit,
    onDismiss: () -> Unit
) {
    val selectedModel = models.firstOrNull { it.id == selectedId }
    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "Select model",
            onClose = onDismiss
        )
        Column(
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(OrchDimens.ScreenPadding)
        ) {
            if (models.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 32.dp)
                ) {
                    OrchEmptyMessage(text = "No models available")
                }
            } else {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    models.forEach { model ->
                        val selected = model.id == selectedId
                        OrchSelectableRow(
                            title = model.name,
                            subtitle = if (model.contextWindow > 0L) {
                                "${formatContext(model.contextWindow)} context"
                            } else {
                                null
                            },
                            selected = selected,
                            onClick = { onSelectModel(model.id) },
                            leading = null
                        )
                    }
                }
            }
            if (selectedModel != null && selectedModel.thinkingLevels.isNotEmpty()) {
                HorizontalDivider(modifier = Modifier.padding(vertical = 14.dp))
                Column(
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.padding(bottom = 4.dp)
                ) {
                    Text(
                        text = "Thinking effort",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                        verticalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        selectedModel.thinkingLevels.forEach { effort ->
                            FilterChip(
                                selected = effort == thinkingEffort,
                                onClick = { onSelectThinkingEffort(effort) },
                                label = {
                                    Text(text = effort.value.replaceFirstChar { it.titlecase(Locale.ROOT) })
                                }
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun AccountSheet(
    name: String?,
    email: String?,
    photoUrl: String? = null,
    budgetUi: BudgetUi,
    onRetryBudget: () -> Unit,
    onSignOut: () -> Unit,
    onDismiss: () -> Unit
) {
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    val displayName = name?.trim()?.takeIf { it.isNotEmpty() } ?: "Signed in"
    val displayEmail = email?.trim()?.takeIf { it.isNotEmpty() }

    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "Account",
            onClose = onDismiss
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(OrchDimens.SectionGap),
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(OrchDimens.ScreenPadding)
        ) {
            OutlinedCard(modifier = Modifier.fillMaxWidth()) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OrchDimens.CardPaddingH),
                    modifier = Modifier.padding(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV)
                ) {
                    OrchUserAvatar(
                        photoUrl = photoUrl,
                        fallbackLabel = name?.takeIf { it.isNotBlank() } ?: displayEmail,
                        size = OrchDimens.AvatarLarge,
                        initialStyle = MaterialTheme.typography.titleLarge
                    )
                    Column(
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                        modifier = Modifier.weight(1f)
                    ) {
                        Text(
                            text = displayName,
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        displayEmail?.let {
                            Text(
                                text = it,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }

            if (budgetUi.error != null) {
                OrchBanner(
                    text = budgetUi.error,
                    isError = true,
                    actionLabel = "Retry",
                    onAction = onRetryBudget
                )
            }

            val budget = budgetUi.budget
            if (budgetUi.loading && budget == null) {
                OutlinedCard(modifier = Modifier.fillMaxWidth()) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = OrchDimens.CardPaddingH, vertical = 20.dp)
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier
                                .size(20.dp)
                                .semantics { contentDescription = "Loading usage" },
                            strokeWidth = 2.dp
                        )
                    }
                }
            } else if (budget != null) {
                val spent = budget.spentUsd.coerceAtLeast(0.0)
                val limit = budget.limitUsd.coerceAtLeast(0.0)
                val ratio = if (limit > 0) (spent / limit).toFloat().coerceIn(0f, 1f) else 0f
                val nearLimit = budget.exceeded || (limit > 0 && ratio > 0.9f)
                OutlinedCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                        modifier = Modifier.padding(horizontal = OrchDimens.CardPaddingH, vertical = OrchDimens.CardPaddingV)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                text = if (budgetUi.loading) "Refreshing usage…" else "Usage this month",
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                text = if (limit > 0) {
                                    String.format(Locale.US, "$%.2f / $%.2f", spent, limit)
                                } else {
                                    String.format(Locale.US, "$%.2f", spent)
                                },
                                style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        LinearProgressIndicator(
                            progress = { ratio },
                            color = if (nearLimit) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                            trackColor = MaterialTheme.colorScheme.surfaceContainerLowest,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp)
                                .clip(CircleShape)
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            if (budget.monthStart.isNotBlank()) {
                                Text(
                                    text = "Period start ${budget.monthStart}",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            } else {
                                Spacer(Modifier.size(0.dp))
                            }
                            if (limit > 0) {
                                Text(
                                    text = String.format(Locale.US, "$%.2f left", budget.remainingUsd.coerceAtLeast(0.0)),
                                    style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                                    color = if (nearLimit) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        }
                        if (budget.exceeded) {
                            OrchBanner(
                                text = "Monthly usage limit reached.",
                                isError = true
                            )
                        }
                    }
                }
            }

            OrchSecondaryButton(
                text = "Sign out",
                onClick = { confirmSignOut = true },
                icon = Codicons.SignOut,
                modifier = Modifier.fillMaxWidth()
            )

            Text(
                text = "Orch ${BuildConfig.VERSION_NAME}",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }

    if (confirmSignOut) {
        OrchAlertDialog(
            title = "Sign out?",
            onDismiss = { confirmSignOut = false },
            confirmLabel = "Sign out",
            destructive = true,
            onConfirm = {
                confirmSignOut = false
                onSignOut()
            }
        ) {
            Text(
                text = "You will need to sign in again to access your workspaces and chats.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

private fun formatContext(tokens: Long): String = when {
    tokens >= 1_000_000L -> {
        val m = tokens / 1_000_000.0
        val rounded = kotlin.math.round(m)
        if (kotlin.math.abs(m - rounded) < 0.05) "${rounded.toLong()}M"
        else String.format(Locale.US, "%.1fM", m)
    }
    tokens >= 1_000L -> "${tokens / 1_000L}K"
    else -> tokens.toString()
}
