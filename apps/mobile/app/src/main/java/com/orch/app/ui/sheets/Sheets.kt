package com.orch.app.ui.sheets

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.BuildConfig
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.ModelInfo
import com.orch.app.ui.BudgetUi
import com.orch.app.ui.DEFAULT_WORKSPACE_NAME
import com.orch.app.ui.FilesUi
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchAlertDialog
import com.orch.app.ui.components.OrchBanner
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchCard
import com.orch.app.ui.components.OrchCenteredSpinner
import com.orch.app.ui.components.OrchDivider
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.components.OrchIconBadge
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.components.OrchSelectableRow
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchUserAvatar
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchShimmerBlock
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
    var query by rememberSaveable(workspace) { mutableStateOf("") }
    var loadedWorkspace by rememberSaveable { mutableStateOf(workspace) }
    val latestPath by rememberUpdatedState(files.currentPath)
    val latestFilesWorkspace by rememberUpdatedState(files.workspace)
    val latestOnBrowse by rememberUpdatedState(onBrowse)
    LaunchedEffect(workspace, query) {
        val workspaceChanged = loadedWorkspace != workspace ||
            (latestFilesWorkspace.isNotEmpty() && latestFilesWorkspace != workspace)
        if (loadedWorkspace != workspace) {
            loadedWorkspace = workspace
        }
        if (query.isNotEmpty()) delay(250)
        latestOnBrowse(if (workspaceChanged) "" else latestPath, query)
    }

    BackHandler(enabled = files.currentPath.isNotEmpty() && query.isBlank()) {
        onNavigateUp()
    }

    val currentLocation = if (files.currentPath.isEmpty()) repoName else "$repoName/${files.currentPath}"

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
                query = query,
                onQueryChange = { query = it },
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
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier
                                .minimumInteractiveComponentSize()
                                .heightIn(min = 44.dp)
                                .clip(MaterialTheme.shapes.small)
                                .clickable(role = Role.Button, onClick = onNavigateUp)
                                .padding(horizontal = 8.dp, vertical = 8.dp)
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
                                color = MaterialTheme.colorScheme.onSurface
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
                    files.loading -> OrchCenteredSpinner()
                    files.error != null -> OrchEmptyMessage(
                        text = files.error,
                        isError = true,
                        actionLabel = "Retry",
                        onAction = { onBrowse(files.currentPath, query) }
                    )
                    isEmpty -> OrchEmptyMessage(text = if (query.isNotBlank()) "No files found" else "Empty folder")
                    query.isNotBlank() -> LazyColumn {
                        items(files.searchEntries, key = { it.path }) { entry ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = OrchDimens.TouchTarget)
                                    .clip(MaterialTheme.shapes.small)
                                    .clickable(role = Role.Button) {
                                        if (!docked) onDismiss()
                                        onOpen(entry.path)
                                    }
                                    .padding(horizontal = OrchDimens.ItemGap, vertical = 9.dp)
                            ) {
                                FileIcon(
                                    name = entry.name,
                                    isDir = false,
                                    size = 18.dp
                                )
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = entry.name,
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
                    else -> LazyColumn {
                        items(files.treeEntries, key = { "${it.isDir}:${it.path}" }) { entry ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = OrchDimens.TouchTarget)
                                    .clip(MaterialTheme.shapes.small)
                                    .clickable(role = Role.Button) {
                                        if (entry.isDir) {
                                            onBrowse(entry.path, "")
                                        } else {
                                            if (!docked) onDismiss()
                                            onOpen(entry.path)
                                        }
                                    }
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

@Composable
fun ProjectPickerSheet(
    projects: List<CloudProjectDto>,
    activeProjectId: String?,
    deletingProjectId: String? = null,
    startsNewChat: Boolean = false,
    onSelectProject: (String?) -> Unit,
    onDeleteProject: ((String) -> Unit)? = null,
    onNewProject: () -> Unit,
    onDismiss: () -> Unit
) {
    var pendingDeleteProject by remember { mutableStateOf<CloudProjectDto?>(null) }

    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "Workspace",
            subtitle = if (projects.isNotEmpty() && onDeleteProject != null) {
                "Switch workspace or hold a project to remove"
            } else {
                "Switch project or start a new one"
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
                title = DEFAULT_WORKSPACE_NAME,
                subtitle = "Default workspace",
                selected = activeProjectId == null,
                enabled = deletingProjectId == null,
                onClick = { onSelectProject(null) },
                leading = {
                    Codicon(
                        glyph = Codicons.Folder,
                        contentDescription = null,
                        tint = if (activeProjectId == null) OrchGlassHighlight else MaterialTheme.colorScheme.onSurfaceVariant,
                        size = 18.dp
                    )
                }
            )
            projects.forEach { project ->
                val selected = project.id == activeProjectId
                val deleting = project.id == deletingProjectId
                OrchSelectableRow(
                    title = project.name,
                    subtitle = project.repoUrl.ifBlank { project.repoDir }.takeIf { it.isNotBlank() },
                    selected = selected,
                    enabled = deletingProjectId == null,
                    onClick = { onSelectProject(project.id) },
                    onLongClick = if (onDeleteProject != null) {
                        { pendingDeleteProject = project }
                    } else {
                        null
                    },
                    onLongClickLabel = "Remove ${project.name}",
                    leading = {
                        Codicon(
                            glyph = Codicons.Folder,
                            contentDescription = null,
                            tint = if (selected) OrchGlassHighlight else MaterialTheme.colorScheme.onSurfaceVariant,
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
            Spacer(Modifier.height(4.dp))
            OrchPrimaryButton(
                text = "New project",
                onClick = onNewProject,
                enabled = deletingProjectId == null,
                icon = Codicons.NewFolder,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }

    pendingDeleteProject?.let { project ->
        OrchAlertDialog(
            title = "Remove project?",
            onDismiss = { pendingDeleteProject = null },
            confirmLabel = "Remove",
            confirmColor = MaterialTheme.colorScheme.error,
            onConfirm = {
                onDeleteProject?.invoke(project.id)
                pendingDeleteProject = null
            }
        ) {
            Text(
                text = "This deletes all conversations in ${project.name} and removes its workspace folder from Orch.",
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ModelSheet(
    models: List<ModelInfo>,
    selectedId: String,
    thinkingEffort: String,
    onSelectModel: (String) -> Unit,
    onSelectThinkingEffort: (String) -> Unit,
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
                        val iconUrl = model.iconUrl?.trim()?.takeIf { it.isNotEmpty() }
                        OrchSelectableRow(
                            title = model.name,
                            subtitle = if (model.contextWindow > 0uL) {
                                "${formatContext(model.contextWindow.toLong())} context"
                            } else {
                                null
                            },
                            selected = selected,
                            onClick = {
                                onSelectModel(model.id)
                                if (model.thinkingEfforts.isEmpty()) {
                                    onDismiss()
                                }
                            },
                            leading = iconUrl?.let { url ->
                                {
                                    OrchIconBadge(
                                        size = 34.dp,
                                        containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                                        shape = MaterialTheme.shapes.small
                                    ) {
                                        AsyncImage(
                                            model = url,
                                            contentDescription = null,
                                            contentScale = ContentScale.Fit,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    }
                                }
                            }
                        )
                    }
                }
            }
            if (selectedModel != null && selectedModel.thinkingEfforts.isNotEmpty()) {
                OrchDivider(modifier = Modifier.padding(vertical = 14.dp))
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
                        selectedModel.thinkingEfforts.forEach { effort ->
                            OrchActionChip(
                                label = effort.replaceFirstChar { it.titlecase(Locale.US) },
                                selected = effort.equals(thinkingEffort, ignoreCase = true),
                                onClick = { onSelectThinkingEffort(effort) }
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
    var confirmSignOut by remember { mutableStateOf(false) }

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
            OrchCard(
                color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.76f),
                border = OrchGlass.CardBorderHighlighted
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OrchDimens.CardPaddingH)
                ) {
                    OrchUserAvatar(
                        photoUrl = photoUrl,
                        fallbackLabel = name ?: email,
                        size = OrchDimens.AvatarLarge,
                        initialStyle = MaterialTheme.typography.titleLarge
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = name ?: "Signed in",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onSurface
                        )
                        email?.let {
                            Text(
                                text = it,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }

            val budget = budgetUi.budget
            when {
                budget != null -> {
                    val ratio = if (budget.limitUsd > 0) (budget.costUsd / budget.limitUsd).toFloat().coerceIn(0f, 1f) else 0f
                    val usageHeading = budget.period.trim().takeIf { it.isNotEmpty() }?.let { "Usage this $it" } ?: "Usage"
                    OrchCard(
                        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.76f),
                        border = OrchGlass.CardBorder
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Text(
                                    text = usageHeading,
                                    style = MaterialTheme.typography.titleMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    modifier = Modifier.weight(1f)
                                )
                                Text(
                                    text = if (budget.limitUsd > 0) {
                                        String.format(Locale.US, "$%.2f / $%.2f", budget.costUsd, budget.limitUsd)
                                    } else {
                                        String.format(Locale.US, "$%.2f", budget.costUsd)
                                    },
                                    style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            LinearProgressIndicator(
                                progress = { ratio },
                                color = if (!budget.allowed || ratio > 0.9f) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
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
                                if (budget.resetsOn.isNotBlank()) {
                                    Text(
                                        text = "Resets ${budget.resetsOn}",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                } else {
                                    Spacer(Modifier.size(0.dp))
                                }
                                if (budget.limitUsd > 0) {
                                    Text(
                                        text = String.format(Locale.US, "$%.2f left", budget.remaining.coerceAtLeast(0.0)),
                                        style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                                        color = if (!budget.allowed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                            if (!budget.allowed) {
                                OrchBanner(
                                    text = if (budget.resetsOn.isNotBlank()) {
                                        "Usage limit reached until ${budget.resetsOn}."
                                    } else {
                                        "Usage limit reached."
                                    },
                                    isError = true
                                )
                            }
                        }
                    }
                }
                budgetUi.loading -> {
                    OrchCard(
                        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.76f),
                        border = OrchGlass.CardBorder
                    ) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            OrchShimmerBlock(
                                modifier = Modifier
                                    .fillMaxWidth(0.45f)
                                    .height(16.dp)
                            )
                            OrchShimmerBlock(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(6.dp),
                                shape = CircleShape
                            )
                            OrchShimmerBlock(
                                modifier = Modifier
                                    .fillMaxWidth(0.35f)
                                    .height(12.dp)
                            )
                        }
                    }
                }
                budgetUi.error != null -> {
                    OrchCard(
                        color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.76f),
                        border = OrchGlass.CardBorder
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Column(
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                                modifier = Modifier.weight(1f)
                            ) {
                                Text(
                                    text = "Monthly usage unavailable",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = MaterialTheme.colorScheme.onSurface
                                )
                                Text(
                                    text = budgetUi.error,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis
                                )
                            }
                            TextButton(onClick = onRetryBudget) {
                                Text("Retry", style = MaterialTheme.typography.labelLarge)
                            }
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
            confirmColor = MaterialTheme.colorScheme.error,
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
    tokens >= 1_000_000 && tokens % 1_000_000 == 0L -> "${tokens / 1_000_000}M"
    tokens >= 1_000_000 -> String.format(Locale.US, "%.1fM", tokens / 1_000_000.0)
    else -> "${tokens / 1000}K"
}
