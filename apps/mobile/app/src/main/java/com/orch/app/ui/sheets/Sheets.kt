package com.orch.app.ui.sheets

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.orch.app.protocol.BudgetDto
import com.orch.app.protocol.CloudProjectDto
import com.orch.app.protocol.ModelInfo
import com.orch.app.ui.FilesUi
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchBottomSheet
import com.orch.app.ui.components.OrchCard
import com.orch.app.ui.components.OrchCenteredSpinner
import com.orch.app.ui.components.OrchEmptyMessage
import com.orch.app.ui.components.OrchIconBadge
import com.orch.app.ui.components.OrchPrimaryButton
import com.orch.app.ui.components.OrchSearchBar
import com.orch.app.ui.components.OrchSecondaryButton
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.icons.Codicon
import com.orch.app.ui.icons.Codicons
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchGlass
import com.orch.app.ui.theme.OrchGlassHighlight
import com.orch.app.ui.theme.OrchMonoLabel
import com.orch.app.ui.theme.OrchObsidianDeep
import kotlinx.coroutines.delay

@Composable
fun FilesSheet(
    repoName: String,
    files: FilesUi,
    onBrowse: (path: String, query: String) -> Unit,
    onNavigateUp: () -> Unit,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit
) {
    OrchBottomSheet(onDismiss = onDismiss) {
        FilesPanelContent(
            repoName = repoName,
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
    files: FilesUi,
    docked: Boolean = false,
    onBrowse: (path: String, query: String) -> Unit,
    onNavigateUp: () -> Unit,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit
) {
    var query by rememberSaveable(repoName) { mutableStateOf("") }
    var loadedRepo by rememberSaveable { mutableStateOf(repoName) }
    val latestPath by rememberUpdatedState(files.currentPath)
    val latestOnBrowse by rememberUpdatedState(onBrowse)
    LaunchedEffect(repoName, query) {
        val repoChanged = loadedRepo != repoName
        if (repoChanged) {
            loadedRepo = repoName
        }
        if (query.isNotEmpty()) delay(250)
        latestOnBrowse(if (repoChanged) "" else latestPath, query)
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
                .padding(horizontal = OrchDimens.ScreenPadding)
                .padding(top = OrchDimens.ItemGap, bottom = OrchDimens.ScreenPadding)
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
                                .heightIn(min = 38.dp)
                                .clip(MaterialTheme.shapes.small)
                                .clickable(onClick = onNavigateUp)
                                .padding(horizontal = 8.dp, vertical = 6.dp)
                        ) {
                            Codicon(
                                glyph = Codicons.ArrowLeft,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.onSurface,
                                size = 15.dp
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
                            color = MaterialTheme.colorScheme.primary
                        )
                    }
                }
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .then(
                        if (docked) Modifier.weight(1f)
                        else Modifier.height(360.dp)
                    )
                    .padding(top = OrchDimens.TightGap)
            ) {
                val isEmpty = if (query.isNotBlank()) files.searchEntries.isEmpty() else files.treeEntries.isEmpty()
                when {
                    files.loading -> OrchCenteredSpinner()
                    files.error != null -> OrchEmptyMessage(text = files.error, isError = true)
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
                                    .clickable {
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
                                        style = OrchMonoLabel,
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
                                    .clickable {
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
                                        size = 16.dp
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
    onSelectProject: (String?) -> Unit,
    onNewProject: () -> Unit,
    onDismiss: () -> Unit
) {
    OrchBottomSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = "Workspace",
            subtitle = "Switch project or start a new one",
            onClose = onDismiss
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .verticalScroll(rememberScrollState())
                .padding(horizontal = OrchDimens.ScreenPadding, vertical = 12.dp)
        ) {
            WorkspaceOptionRow(
                title = "General",
                subtitle = "Scratch workspace",
                selected = activeProjectId == null,
                onClick = { onSelectProject(null) }
            )
            projects.forEach { project ->
                WorkspaceOptionRow(
                    title = project.name,
                    subtitle = project.repoUrl.ifBlank { project.repoDir }.takeIf { it.isNotBlank() },
                    selected = project.id == activeProjectId,
                    onClick = { onSelectProject(project.id) }
                )
            }
            Spacer(Modifier.height(4.dp))
            OrchPrimaryButton(
                text = "New project",
                onClick = onNewProject,
                icon = Codicons.NewFolder,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

@Composable
private fun WorkspaceOptionRow(
    title: String,
    subtitle: String?,
    selected: Boolean,
    onClick: () -> Unit
) {
    val rowShape = RoundedCornerShape(16.dp)
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 54.dp)
            .clip(rowShape)
            .background(
                if (selected) OrchGlassHighlight.copy(alpha = 0.11f)
                else MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.56f)
            )
            .border(
                border = if (selected) {
                    OrchGlass.specularBorder(topAlpha = 0.26f, bottomAlpha = 0.08f)
                } else {
                    OrchGlass.cardBorder()
                },
                shape = rowShape
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp)
    ) {
        Codicon(
            glyph = Codicons.Folder,
            contentDescription = null,
            tint = if (selected) OrchGlassHighlight else MaterialTheme.colorScheme.onSurfaceVariant,
            size = 18.dp
        )
        Column(
            verticalArrangement = Arrangement.spacedBy(2.dp),
            modifier = Modifier.weight(1f)
        ) {
            Text(
                text = title,
                style = MaterialTheme.typography.titleSmall.copy(
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                ),
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
        if (selected) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(26.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.primary)
            ) {
                Codicon(
                    glyph = Codicons.Check,
                    contentDescription = "Selected",
                    tint = MaterialTheme.colorScheme.onPrimary,
                    size = 15.dp
                )
            }
        }
    }
}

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
                .padding(horizontal = OrchDimens.ScreenPadding, vertical = 12.dp)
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
                        val rowShape = RoundedCornerShape(16.dp)
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 58.dp)
                                .clip(rowShape)
                                .background(
                                    if (selected) OrchGlassHighlight.copy(alpha = 0.11f)
                                    else MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.56f)
                                )
                                .border(
                                    border = if (selected) {
                                        OrchGlass.specularBorder(topAlpha = 0.28f, bottomAlpha = 0.08f)
                                    } else {
                                        OrchGlass.cardBorder()
                                    },
                                    shape = rowShape
                                )
                                .clickable { onSelectModel(model.id) }
                                .padding(horizontal = 14.dp, vertical = 11.dp)
                        ) {
                            model.iconUrl?.trim()?.takeIf { it.isNotEmpty() }?.let { url ->
                                OrchIconBadge(
                                    size = 34.dp,
                                    containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
                                    shape = RoundedCornerShape(10.dp)
                                ) {
                                    AsyncImage(
                                        model = url,
                                        contentDescription = null,
                                        contentScale = ContentScale.Fit,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                            Column(
                                verticalArrangement = Arrangement.spacedBy(2.dp),
                                modifier = Modifier.weight(1f)
                            ) {
                                Text(
                                    text = model.name,
                                    style = MaterialTheme.typography.titleMedium.copy(
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium
                                    ),
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                if (model.contextWindow > 0uL) {
                                    Text(
                                        text = "${formatContext(model.contextWindow.toLong())} context",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant
                                    )
                                }
                            }
                            if (selected) {
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier
                                        .size(26.dp)
                                        .clip(CircleShape)
                                        .background(MaterialTheme.colorScheme.primary)
                                ) {
                                    Codicon(
                                        glyph = Codicons.Check,
                                        contentDescription = "Selected",
                                        tint = MaterialTheme.colorScheme.onPrimary,
                                        size = 15.dp
                                    )
                                }
                            }
                        }
                    }
                }
            }
            if (selectedModel != null && selectedModel.thinkingEfforts.isNotEmpty()) {
                HorizontalDivider(
                    thickness = 0.75.dp,
                    color = OrchGlassHighlight.copy(alpha = 0.08f),
                    modifier = Modifier.padding(vertical = 14.dp)
                )
                Column(
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.padding(bottom = 4.dp)
                ) {
                    Text(
                        text = "Thinking effort",
                        style = MaterialTheme.typography.titleMedium,
                        color = MaterialTheme.colorScheme.onSurface
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(OrchDimens.ItemGap),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        selectedModel.thinkingEfforts.forEach { effort ->
                            OrchActionChip(
                                label = effort.replaceFirstChar(Char::uppercase),
                                selected = effort.equals(thinkingEffort, ignoreCase = true),
                                onClick = { onSelectThinkingEffort(effort) },
                                modifier = Modifier.weight(1f)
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
    budget: BudgetDto?,
    onSignOut: () -> Unit,
    onDismiss: () -> Unit
) {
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
                color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f),
                border = OrchGlass.specularBorder(topAlpha = 0.20f, bottomAlpha = 0.05f)
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(OrchDimens.CardPaddingH)
                ) {
                    OrchIconBadge(size = OrchDimens.AvatarLarge, shape = CircleShape) {
                        Text(
                            text = (name ?: email ?: "?").take(1).uppercase(),
                            style = MaterialTheme.typography.titleLarge,
                            color = MaterialTheme.colorScheme.onSurface
                        )
                    }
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
            if (budget != null) {
                val ratio = if (budget.limitUsd > 0) (budget.costUsd / budget.limitUsd).toFloat().coerceIn(0f, 1f) else 0f
                OrchCard(
                    color = MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.72f),
                    border = OrchGlass.cardBorder()
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Text(
                                text = "Monthly usage",
                                style = MaterialTheme.typography.titleMedium,
                                color = MaterialTheme.colorScheme.onSurface,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                text = "$%.2f / $%.2f".format(budget.costUsd, budget.limitUsd),
                                style = OrchMonoLabel,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                        LinearProgressIndicator(
                            progress = { ratio },
                            color = if (ratio > 0.9f) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                            trackColor = OrchObsidianDeep,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp)
                                .clip(CircleShape)
                        )
                        if (budget.resetsOn.isNotBlank()) {
                            Text(
                                text = "Resets ${budget.resetsOn}",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }
            OrchSecondaryButton(
                text = "Sign out",
                onClick = onSignOut,
                icon = Codicons.SignOut,
                modifier = Modifier.fillMaxWidth()
            )
        }
    }
}

private fun formatContext(tokens: Long): String = when {
    tokens >= 1_000_000 && tokens % 1_000_000 == 0L -> "${tokens / 1_000_000}M"
    tokens >= 1_000_000 -> "%.1fM".format(tokens / 1_000_000.0)
    else -> "${tokens / 1000}K"
}

