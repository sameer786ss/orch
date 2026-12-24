package com.orch.app.ui.sheets

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.ListItem
import androidx.compose.material3.ListItemDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.BuildConfig
import com.orch.app.data.normalizeFilePath
import com.orch.app.data.normalizeWorkspacePath
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.OrchNetwork
import com.orch.app.protocol.model.ModelOption
import com.orch.app.protocol.model.ThinkingLevel
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.ui.BudgetUi
import com.orch.app.ui.FilesUi
import com.orch.app.ui.chat.label
import com.orch.app.ui.components.OrchAvatar
import com.orch.app.ui.components.OrchChip
import com.orch.app.ui.components.OrchConfirmSheet
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchRunStatusIndicator
import com.orch.app.ui.components.OrchSearchField
import com.orch.app.ui.components.OrchSegmentedControl
import com.orch.app.ui.components.OrchSheet
import com.orch.app.ui.components.OrchSheetHeader
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.components.OrchWavyProgress
import com.orch.app.ui.components.StackPosition
import com.orch.app.ui.components.formatTokenCount
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.components.stackPosition
import com.orch.app.ui.components.stackShape
import com.orch.app.ui.filesRequestKey
import com.orch.app.ui.icons.FileIcon
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.isScratchWorkspace
import com.orch.app.ui.theme.OrchTextStyles
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.theme.ThemeMode
import com.orch.app.ui.workspaces.WorkspaceGlyph
import com.orch.app.ui.workspaces.workspaceActivity
import com.orch.app.ui.workspaces.workspaceEntries
import com.orch.app.ui.workspaces.workspaceSummarySubtitle
import kotlinx.coroutines.delay
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

@Composable
fun FilesSheet(
    workspaceLabel: String,
    workspaceUri: String,
    files: FilesUi,
    changedPaths: Set<String>,
    onBrowse: (path: String, query: String) -> Unit,
    onNavigateUp: () -> Unit,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit
) {
    OrchSheet(onDismiss = onDismiss) {
        FilesPanelContent(
            workspaceLabel = workspaceLabel,
            workspaceUri = workspaceUri,
            files = files,
            changedPaths = changedPaths,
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
    workspaceLabel: String,
    workspaceUri: String,
    files: FilesUi,
    changedPaths: Set<String>,
    docked: Boolean,
    onBrowse: (path: String, query: String) -> Unit,
    onNavigateUp: () -> Unit,
    onOpen: (String) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val normalizedWorkspace = remember(workspaceUri) { normalizeWorkspacePath(workspaceUri) }
    val searchState = key(normalizedWorkspace) { rememberTextFieldState() }
    val query by remember(searchState) { derivedStateOf { searchState.text.toString().trim() } }
    var debouncing by remember(normalizedWorkspace) { mutableStateOf(false) }
    val latestFiles by rememberUpdatedState(files)
    val latestOnBrowse by rememberUpdatedState(onBrowse)

    LaunchedEffect(normalizedWorkspace, query) {
        val current = latestFiles
        val sameWorkspace = normalizeWorkspacePath(current.workspace) == normalizedWorkspace
        val dir = if (sameWorkspace) current.currentPath else ""
        if (query.isNotEmpty()) {
            debouncing = true
            delay(250)
            debouncing = false
            latestOnBrowse(dir, query)
        } else {
            debouncing = false
            val targetKey = filesRequestKey(normalizedWorkspace, dir, "")
            if (current.loadedKey != targetKey) {
                latestOnBrowse(dir, "")
            }
        }
    }

    val segments = remember(files.currentPath) {
        files.currentPath.trim('/').split('/').filter { it.isNotEmpty() }
    }
    val subtitle = if (isScratchWorkspace(workspaceUri)) "Cloud workspace" else "$workspaceLabel · cloud sandbox"

    Column(modifier = Modifier.fillMaxWidth()) {
        OrchSheetHeader(
            title = "Files",
            subtitle = subtitle,
            onClose = onDismiss
        )
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, bottom = 10.dp)
        ) {
            if (segments.isNotEmpty() && query.isBlank()) {
                AssistChip(
                    onClick = onNavigateUp,
                    label = { Symbol(Symbols.ArrowBack, contentDescription = "Up a folder", size = 16.dp, autoMirror = true) },
                    shape = RoundedCornerShape(16.dp),
                    colors = AssistChipDefaults.assistChipColors(
                        containerColor = colors.sheetContainer,
                        labelColor = scheme.onSurface
                    ),
                    border = null
                )
            }
            OrchChip(
                label = workspaceLabel,
                selected = segments.isEmpty() && query.isBlank(),
                containerColor = colors.sheetContainer,
                onClick = { onBrowse("", "") }
            )
            segments.forEachIndexed { index, segment ->
                Symbol(Symbols.ChevronRight, contentDescription = null, size = 16.dp, tint = colors.textTertiary, autoMirror = true)
                OrchChip(
                    label = segment,
                    selected = index == segments.lastIndex && query.isBlank(),
                    containerColor = colors.sheetContainer,
                    onClick = { onBrowse(segments.take(index + 1).joinToString("/"), "") }
                )
            }
        }
        OrchSearchField(
            state = searchState,
            placeholder = "Search files",
            containerColor = colors.sheetContainer,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 6.dp)
        )
        if (files.treeTruncated && query.isBlank()) {
            Text(
                text = "Showing the first entries in this folder",
                style = MaterialTheme.typography.labelSmall,
                color = colors.textTertiary,
                modifier = Modifier.padding(horizontal = 24.dp, vertical = 4.dp)
            )
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .then(if (docked) Modifier.weight(1f) else Modifier.heightIn(min = 240.dp, max = 460.dp))
        ) {
            val isEmpty = if (query.isNotBlank()) files.searchEntries.isEmpty() else files.treeEntries.isEmpty()
            when {
                files.loading || debouncing -> Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxSize()) {
                    OrchLoader(size = 36.dp, color = scheme.primary)
                }
                files.error != null -> OrchEmptyState(
                    title = files.error,
                    glyph = Symbols.Warning,
                    isError = true,
                    actionLabel = "Retry",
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
                            changed = normalizeFilePath(entry.path) in changedPaths,
                            onClick = {
                                if (!docked) onDismiss()
                                onOpen(entry.path)
                            }
                        )
                    }
                }
                else -> LazyColumn(modifier = Modifier.fillMaxSize()) {
                    items(files.treeEntries, key = { "${it.isDir}:${it.path}" }) { entry ->
                        FileRow(
                            name = entry.name,
                            detail = null,
                            isDir = entry.isDir,
                            changed = !entry.isDir && normalizeFilePath(entry.path) in changedPaths,
                            onClick = {
                                if (entry.isDir) {
                                    onBrowse(entry.path, "")
                                } else {
                                    if (!docked) onDismiss()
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
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    ListItem(
        supportingContent = if (detail != null) {
            {
                Text(
                    text = detail,
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.textTertiary,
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
                        Text(text = "changed", style = MaterialTheme.typography.labelSmall, color = colors.accentInk)
                    }
                    if (isDir) {
                        Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = colors.textTertiary, autoMirror = true)
                    }
                }
            }
        } else {
            null
        },
        colors = ListItemDefaults.colors(containerColor = Color.Transparent),
        modifier = Modifier
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 8.dp)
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

@Composable
fun ModelSheet(
    models: List<ModelOption>,
    selectedId: String,
    thinkingEffort: ThinkingLevel,
    onSelectModel: (String) -> Unit,
    onSelectThinkingEffort: (ThinkingLevel) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val selectedModel = models.firstOrNull { it.id == selectedId }
    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(title = "Model", subtitle = "Applies from your next message", onClose = onDismiss)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(bottom = 12.dp)
        ) {
            if (models.isEmpty()) {
                Box(modifier = Modifier.height(160.dp)) {
                    OrchEmptyState(title = "No models available", glyph = Symbols.Memory)
                }
            }
            Column(
                verticalArrangement = Arrangement.spacedBy(3.dp),
                modifier = Modifier
                    .padding(horizontal = 16.dp)
                    .selectableGroup()
            ) {
                models.forEachIndexed { index, model ->
                    val isSelected = model.id == selectedId
                    val shape = stackShape(stackPosition(index, models.size), outer = 22.dp, inner = 6.dp)
                    ListItem(
                        supportingContent = {
                            Text(
                                text = modelDetails(model),
                                style = MaterialTheme.typography.bodySmall,
                                color = scheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        },
                        trailingContent = {
                            RadioButton(selected = isSelected, onClick = null)
                        },
                        colors = ListItemDefaults.colors(
                            containerColor = if (isSelected) scheme.surfaceContainerHighest else colors.sheetContainer
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(shape)
                            .selectable(selected = isSelected, role = Role.RadioButton) { onSelectModel(model.id) }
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
                    modifier = Modifier.padding(horizontal = 20.dp)
                )
            }
        }
    }
}

private fun modelDetails(model: ModelOption): String = buildList {
    if (model.contextWindow > 0L) add("${formatTokenCount(model.contextWindow, compactWhole = true)} context")
    if (model.vision) add("Vision")
    if (model.reasoning) add("Reasoning")
}.joinToString(" · ")

@Composable
fun AccountSheet(
    name: String?,
    email: String?,
    photoUrl: String?,
    budgetUi: BudgetUi,
    themeMode: ThemeMode,
    connectedConnectors: Int,
    onRetryBudget: () -> Unit,
    onOpenConnectors: () -> Unit,
    onOpenAppearance: () -> Unit,
    onSignOut: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val context = LocalContext.current
    val uriHandler = LocalUriHandler.current
    var confirmSignOut by rememberSaveable { mutableStateOf(false) }
    val displayName = name?.trim()?.takeIf { it.isNotEmpty() } ?: "Signed in"
    val displayEmail = email?.trim()?.takeIf { it.isNotEmpty() }
    val webBase = OrchNetwork.webAppBaseUrl

    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(
            title = displayName,
            subtitle = displayEmail,
            onClose = onDismiss,
            leading = {
                OrchAvatar(photoUrl = photoUrl, fallbackLabel = name ?: displayEmail, size = 56.dp)
            }
        )
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
        ) {
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = colors.sheetContainer,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
            ) {
                UsageBlock(budgetUi = budgetUi, onRetry = onRetryBudget)
            }
            Spacer(Modifier.height(12.dp))
            Column(
                verticalArrangement = Arrangement.spacedBy(3.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp)
            ) {
                AccountRow(
                    glyph = Symbols.Extension,
                    title = "Connectors",
                    value = if (connectedConnectors > 0) "$connectedConnectors on" else null,
                    position = stackPosition(0, 4),
                    onClick = onOpenConnectors
                )
                AccountRow(
                    glyph = Symbols.Notifications,
                    title = "Notifications",
                    value = "Approvals, live progress",
                    position = stackPosition(1, 4),
                    onClick = {
                        context.startActivity(
                            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                                .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        )
                    }
                )
                AccountRow(
                    glyph = Symbols.Palette,
                    title = "Appearance",
                    value = themeMode.label,
                    position = stackPosition(2, 4),
                    onClick = onOpenAppearance
                )
                AccountRow(
                    glyph = Symbols.Logout,
                    title = "Sign out",
                    destructive = true,
                    showChevron = false,
                    position = stackPosition(3, 4),
                    onClick = { confirmSignOut = true }
                )
            }
            Row(
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 10.dp, bottom = 8.dp)
            ) {
                Text(
                    text = "Orch ${BuildConfig.VERSION_NAME}",
                    style = MaterialTheme.typography.labelSmall,
                    color = colors.textTertiary
                )
                FooterLink(label = "Terms", onClick = { openExternalUri(uriHandler, "$webBase/terms", area = "account", action = "open_terms") })
                FooterLink(label = "Privacy", onClick = { openExternalUri(uriHandler, "$webBase/privacy", area = "account", action = "open_privacy") })
            }
        }
    }

    if (confirmSignOut) {
        OrchConfirmSheet(
            title = "Sign out?",
            body = "You'll need to sign in again to see your workspaces and runs.",
            confirmLabel = "Sign out",
            glyph = Symbols.Logout,
            onConfirm = {
                confirmSignOut = false
                onSignOut()
            },
            onDismiss = { confirmSignOut = false }
        )
    }
}

@Composable
private fun AccountRow(
    glyph: String,
    title: String,
    position: StackPosition,
    onClick: () -> Unit,
    value: String? = null,
    destructive: Boolean = false,
    showChevron: Boolean = true
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val tint = if (destructive) scheme.error else scheme.onSurfaceVariant
    ListItem(
        leadingContent = {
            Symbol(glyph = glyph, contentDescription = null, size = 22.dp, tint = tint)
        },
        trailingContent = if (value != null || showChevron) {
            {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    if (value != null) {
                        Text(
                            text = value,
                            style = MaterialTheme.typography.bodySmall,
                            color = colors.textTertiary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    if (showChevron) {
                        Symbol(Symbols.ChevronRight, contentDescription = null, size = 18.dp, tint = colors.textTertiary, autoMirror = true)
                    }
                }
            }
        } else {
            null
        },
        colors = ListItemDefaults.colors(containerColor = colors.sheetContainer),
        modifier = Modifier
            .clip(stackShape(position, outer = 22.dp, inner = 6.dp))
            .clickable(role = Role.Button, onClick = onClick)
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.bodyMedium,
            color = if (destructive) scheme.error else scheme.onSurface
        )
    }
}

@Composable
private fun FooterLink(label: String, onClick: () -> Unit) {
    Text(
        text = "  ·  $label",
        style = MaterialTheme.typography.labelSmall,
        color = OrchTheme.colors.textTertiary,
        modifier = Modifier
            .clip(MaterialTheme.shapes.extraSmall)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(vertical = 6.dp)
    )
}

private fun resetDateLabel(monthStart: String): String? = runCatching {
    LocalDate.parse(monthStart.take(10))
        .plusMonths(1)
        .format(DateTimeFormatter.ofPattern("MMM d", Locale.getDefault()))
}.getOrNull()

@Composable
private fun UsageBlock(budgetUi: BudgetUi, onRetry: () -> Unit) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val budget = budgetUi.budget
    Column(modifier = Modifier.padding(horizontal = 18.dp, vertical = 14.dp)) {
        if (budgetUi.error != null) {
            OrchNotice(text = budgetUi.error, isError = true, actionLabel = "Retry", onAction = onRetry)
            Spacer(Modifier.height(8.dp))
        }
        Text(
            text = if (budgetUi.loading && budget != null) "Refreshing usage…" else "Usage this month",
            style = OrchTextStyles.SectionLabel,
            color = scheme.onSurfaceVariant
        )
        if (budget == null) {
            if (budgetUi.loading) {
                Box(contentAlignment = Alignment.CenterStart, modifier = Modifier.height(64.dp)) {
                    OrchLoader(size = 28.dp, color = scheme.primary)
                }
            }
            return@Column
        }
        val spent = budget.spentUsd.coerceAtLeast(0.0)
        val limit = budget.limitUsd.coerceAtLeast(0.0)
        val ratio = if (limit > 0) (spent / limit).toFloat().coerceIn(0f, 1f) else 0f
        val nearLimit = budget.exceeded || (limit > 0 && ratio > 0.9f)
        Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.padding(top = 4.dp, bottom = 12.dp)
        ) {
            Text(
                text = String.format(Locale.US, "$%.2f", spent),
                style = MaterialTheme.typography.displayMedium,
                color = if (nearLimit) scheme.error else scheme.onSurface
            )
            if (limit > 0) {
                Text(
                    text = String.format(Locale.US, "of $%.2f", limit),
                    style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Normal),
                    color = scheme.onSurfaceVariant,
                    modifier = Modifier.padding(bottom = 6.dp)
                )
            }
        }
        if (limit > 0) {
            OrchWavyProgress(progress = ratio, color = if (nearLimit) scheme.error else scheme.primary)
        }
        Row(
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 12.dp)
        ) {
            Text(
                text = if (limit > 0) String.format(Locale.US, "$%.2f left", budget.remainingUsd.coerceAtLeast(0.0)) else "No monthly limit",
                style = MaterialTheme.typography.bodySmall,
                color = if (nearLimit) scheme.error else scheme.onSurfaceVariant
            )
            resetDateLabel(budget.monthStart)?.let { reset ->
                Text(text = "Resets $reset", style = MaterialTheme.typography.bodySmall, color = colors.textTertiary)
            }
        }
        if (budget.exceeded) {
            Spacer(Modifier.height(10.dp))
            OrchNotice(text = "Monthly usage limit reached. New runs start next period.", isError = true)
        }
    }
}

@Composable
fun AppearanceSheet(
    mode: ThemeMode,
    onSelect: (ThemeMode) -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val entries = ThemeMode.entries
    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(title = "Appearance", onClose = onDismiss)
        Column(
            verticalArrangement = Arrangement.spacedBy(3.dp),
            modifier = Modifier
                .padding(horizontal = 16.dp)
                .selectableGroup()
        ) {
            entries.forEachIndexed { index, option ->
                val isSelected = option == mode
                ListItem(
                    supportingContent = if (option == ThemeMode.System) {
                        { Text(text = "Match your device", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant) }
                    } else {
                        null
                    },
                    leadingContent = {
                        Symbol(
                            glyph = when (option) {
                                ThemeMode.System -> Symbols.Contrast
                                ThemeMode.Light -> Symbols.LightMode
                                ThemeMode.Dark -> Symbols.DarkMode
                            },
                            contentDescription = null,
                            size = 22.dp,
                            tint = scheme.onSurfaceVariant
                        )
                    },
                    trailingContent = {
                        RadioButton(selected = isSelected, onClick = null)
                    },
                    colors = ListItemDefaults.colors(
                        containerColor = if (isSelected) scheme.surfaceContainerHighest else colors.sheetContainer
                    ),
                    modifier = Modifier
                        .clip(stackShape(stackPosition(index, entries.size), outer = 22.dp, inner = 6.dp))
                        .selectable(selected = isSelected, role = Role.RadioButton) { onSelect(option) }
                ) {
                    Text(
                        text = option.label,
                        style = OrchTextStyles.RowTitle,
                        color = scheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
fun WorkspacePickerSheet(
    workspaces: List<WorkspaceRef>,
    sessions: List<ThreadSummary>,
    selectedUri: String?,
    includeAll: Boolean,
    title: String,
    subtitle: String,
    onSelect: (String?) -> Unit,
    onNewWorkspace: () -> Unit,
    onDismiss: () -> Unit
) {
    val colors = OrchTheme.colors
    val entries = remember(workspaces) { workspaceEntries(workspaces) }
    val activity = remember(sessions, entries) { workspaceActivity(sessions, entries) }
    val searchState = rememberTextFieldState()
    val query by remember(searchState) { derivedStateOf { searchState.text.toString().trim() } }
    val filtered = remember(entries, query) {
        if (query.isEmpty()) entries else entries.filter {
            it.label.contains(query, ignoreCase = true) || (it.repoUrl?.contains(query, ignoreCase = true) == true)
        }
    }
    val selectedKey = remember(selectedUri) { selectedUri?.let { normalizeWorkspacePath(it) } }
    val showAll = includeAll && query.isEmpty()
    val listOffset = if (showAll) 1 else 0
    val totalCount = listOffset + filtered.size + 1
    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(title = title, subtitle = subtitle, onClose = onDismiss)
        if (entries.size > 5) {
            OrchSearchField(
                state = searchState,
                placeholder = "Search workspaces",
                containerColor = colors.sheetContainer,
                modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp)
            )
        }
        LazyColumn(
            verticalArrangement = Arrangement.spacedBy(3.dp),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 2.dp),
            modifier = Modifier.heightIn(max = 480.dp)
        ) {
            if (showAll) {
                item(key = "all") {
                    PickerRow(
                        title = "All workspaces",
                        subtitle = if (sessions.size == 1) "1 run" else "${sessions.size} runs",
                        selected = selectedKey == null,
                        waiting = false,
                        running = false,
                        position = stackPosition(0, totalCount),
                        icon = { WorkspaceGlyph(entry = null) },
                        onClick = { onSelect(null) }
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
                    position = stackPosition(listOffset + index, totalCount),
                    icon = { WorkspaceGlyph(entry = entry) },
                    onClick = { onSelect(entry.uri) }
                )
            }
            item(key = "new") {
                ListItem(
                    leadingContent = {
                        OrchTile(color = MaterialTheme.colorScheme.primaryContainer, contentColor = colors.accentInk) {
                            Symbol(Symbols.Add, contentDescription = null, size = 22.dp)
                        }
                    },
                    colors = ListItemDefaults.colors(containerColor = colors.sheetContainer),
                    modifier = Modifier
                        .clip(stackShape(stackPosition(totalCount - 1, totalCount), outer = 22.dp, inner = 6.dp))
                        .clickable(role = Role.Button, onClick = onNewWorkspace)
                ) {
                    Text(
                        text = "New workspace",
                        style = OrchTextStyles.RowTitle,
                        color = colors.accentInk,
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
    position: StackPosition,
    icon: @Composable () -> Unit,
    onClick: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    ListItem(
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
        colors = ListItemDefaults.colors(
            containerColor = if (selected) scheme.surfaceContainerHighest else colors.sheetContainer
        ),
        modifier = Modifier
            .clip(stackShape(position, outer = 22.dp, inner = 6.dp))
            .clickable(role = Role.Button, onClick = onClick)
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

@Composable
fun UsageSheet(
    promptTokens: Long,
    contextWindow: Long,
    ratio: Float,
    compacting: Boolean,
    onDismiss: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val threshold = OrchConstants.COMPACTION_THRESHOLD_RATIO.toFloat()
    OrchSheet(onDismiss = onDismiss) {
        OrchSheetHeader(title = "Context", onClose = onDismiss)
        Column(modifier = Modifier.padding(start = 24.dp, end = 24.dp, bottom = 16.dp)) {
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                Text(
                    text = formatTokenCount(promptTokens),
                    style = MaterialTheme.typography.headlineLarge,
                    color = if (ratio >= threshold) scheme.error else scheme.onSurface
                )
                if (contextWindow > 0L) {
                    Text(
                        text = "of ${formatTokenCount(contextWindow, compactWhole = true)} tokens",
                        style = MaterialTheme.typography.bodyMedium,
                        color = scheme.onSurfaceVariant,
                        modifier = Modifier.padding(bottom = 4.dp)
                    )
                }
            }
            if (contextWindow > 0L) {
                Spacer(Modifier.height(14.dp))
                OrchWavyProgress(progress = ratio, color = if (ratio >= threshold) scheme.error else scheme.primary)
            }
            Spacer(Modifier.height(14.dp))
            Text(
                text = if (compacting) {
                    "Compacting now. Older turns are summarized so the run can keep going."
                } else {
                    "Orch summarizes older turns automatically at ${OrchConstants.COMPACTION_THRESHOLD_PCT}%. Your messages and files are kept."
                },
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Start
            )
        }
    }
}
