package com.orch.app.ui.workspaces

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.ButtonGroupDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchButtonStyle
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchListScaffold
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.components.OrchTopBar
import com.orch.app.ui.components.SegmentPosition
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.home.LaunchAction
import com.orch.app.ui.home.LauncherPill
import com.orch.app.ui.home.rememberNowMillis
import com.orch.app.ui.icons.Symbol
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.runs.DeleteRunConfirmSheet
import com.orch.app.ui.runs.groupRuns
import com.orch.app.ui.runs.runSections
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchShapes
import com.orch.app.ui.theme.OrchTheme

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun WorkspaceScreen(
    entry: WorkspaceEntry,
    sessions: List<ThreadSummary>,
    deleting: Boolean,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onOpenRun: (String) -> Unit,
    onDeleteRun: (String) -> Unit,
    onOpenFiles: () -> Unit,
    onOpenTerminal: () -> Unit,
    onLaunch: (LaunchAction) -> Unit,
    onDelete: () -> Unit
) {
    val colors = OrchTheme.colors
    val scheme = MaterialTheme.colorScheme
    val uriHandler = LocalUriHandler.current
    val nowMillis = rememberNowMillis()
    val groups = remember(sessions) { groupRuns(sessions) }
    var menuOpen by remember { mutableStateOf(false) }
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    var pendingRunDelete by rememberSaveable { mutableStateOf<String?>(null) }
    val openRepo: (() -> Unit)? = entry.repoUrl?.let { url ->
        { openExternalUri(uriHandler, url, area = "workspace", action = "open_repo") }
    }
    val hasMenu = openRepo != null || !entry.isDefault

    OrchListScaffold(
        imeInsets = true,
        snackbarHostState = snackbarHostState,
        topBar = {
            OrchTopBar(
                leading = {
                    OrchIconButton(glyph = Symbols.ArrowBack, contentDescription = "Back", onClick = onBack, autoMirror = true)
                    Spacer(Modifier.weight(1f))
                },
                actions = {
                    if (deleting) {
                        OrchLoader(size = 20.dp, color = scheme.error)
                    } else if (hasMenu) {
                        Box {
                            OrchIconButton(glyph = Symbols.MoreHoriz, contentDescription = "More options", onClick = { menuOpen = true })
                            DropdownMenu(
                                expanded = menuOpen,
                                onDismissRequest = { menuOpen = false },
                                shape = OrchShapes.Menu,
                                containerColor = colors.menu,
                                shadowElevation = 0.dp,
                                tonalElevation = 0.dp
                            ) {
                                if (openRepo != null) {
                                    DropdownMenuItem(
                                        leadingIcon = { Symbol(Symbols.OpenInNew, contentDescription = null, size = 20.dp, tint = scheme.onSurfaceVariant) },
                                        text = { Text("Open repository", style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface) },
                                        onClick = {
                                            menuOpen = false
                                            openRepo()
                                        }
                                    )
                                }
                                if (!entry.isDefault) {
                                    DropdownMenuItem(
                                        leadingIcon = { Symbol(Symbols.Delete, contentDescription = null, size = 20.dp, tint = scheme.error) },
                                        text = { Text("Delete workspace", style = MaterialTheme.typography.bodyMedium, color = scheme.error) },
                                        onClick = {
                                            menuOpen = false
                                            confirmDelete = true
                                        }
                                    )
                                }
                            }
                        }
                    }
                }
            )
        },
        bottomBar = {
            LauncherPill(
                placeholder = "Start a run in ${entry.label}",
                onLaunch = onLaunch,
                modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)
            )
        }
    ) { topBarInset ->
        LazyColumn(
            contentPadding = PaddingValues(top = topBarInset, bottom = 12.dp),
            modifier = Modifier
                .widthIn(max = OrchDimens.ContentMaxWidth)
                .fillMaxSize()
        ) {
            item(key = "header") {
                WorkspaceHeader(
                    entry = entry,
                    onOpenRepo = openRepo
                )
            }
            item(key = "actions") {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(ButtonGroupDefaults.ConnectedSpaceBetween),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp)
                ) {
                    OrchButton(
                        text = "Files",
                        onClick = onOpenFiles,
                        style = OrchButtonStyle.Tonal,
                        glyph = Symbols.FolderOpen,
                        position = SegmentPosition.Leading,
                        tonalColor = scheme.surfaceContainer,
                        modifier = Modifier.weight(1f)
                    )
                    OrchButton(
                        text = "Terminal",
                        onClick = onOpenTerminal,
                        style = OrchButtonStyle.Tonal,
                        glyph = Symbols.Terminal,
                        position = SegmentPosition.Middle,
                        tonalColor = scheme.surfaceContainer,
                        modifier = Modifier.weight(1f)
                    )
                    OrchButton(
                        text = "New run",
                        onClick = { onLaunch(LaunchAction.Type) },
                        glyph = Symbols.Add,
                        position = SegmentPosition.Trailing,
                        modifier = Modifier.weight(1f)
                    )
                }
            }
            if (sessions.isEmpty()) {
                item(key = "empty") {
                    Text(
                        text = "No runs here yet. Start one below and it shows up here.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.textTertiary,
                        modifier = Modifier.padding(horizontal = 22.dp, vertical = 24.dp)
                    )
                }
            } else {
                item(key = "gap") { Spacer(Modifier.height(6.dp)) }
                runSections(
                    groups = groups,
                    nowMillis = nowMillis,
                    showWorkspace = false,
                    onOpen = onOpenRun,
                    onRequestDelete = { pendingRunDelete = it.id }
                )
            }
        }
    }

    if (confirmDelete) {
        DeleteWorkspaceConfirmSheet(
            label = entry.label,
            onConfirm = {
                confirmDelete = false
                onDelete()
            },
            onDismiss = { confirmDelete = false }
        )
    }

    pendingRunDelete?.let { id ->
        DeleteRunConfirmSheet(
            onConfirm = {
                pendingRunDelete = null
                onDeleteRun(id)
            },
            onDismiss = { pendingRunDelete = null }
        )
    }
}

@Composable
private fun WorkspaceHeader(entry: WorkspaceEntry, onOpenRepo: (() -> Unit)?) {
    val scheme = MaterialTheme.colorScheme
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 22.dp, end = 22.dp, top = 2.dp, bottom = 18.dp)
    ) {
        OrchTile(size = 56.dp, shape = MaterialTheme.shapes.large) {
            WorkspaceGlyph(entry = entry, size = 26.dp)
        }
        Text(
            text = entry.label,
            style = MaterialTheme.typography.headlineLarge,
            color = scheme.onSurface,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.padding(top = 14.dp)
        )
        val repoUrl = entry.repoUrl
        if (repoUrl != null && onOpenRepo != null) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier
                    .padding(top = 4.dp)
                    .clip(MaterialTheme.shapes.extraSmall)
                    .clickable(onClickLabel = "Open repository", role = Role.Button, onClick = onOpenRepo)
                    .padding(vertical = 2.dp)
            ) {
                Text(
                    text = repoUrl.removePrefix("https://").removePrefix("http://").removeSuffix(".git"),
                    style = MaterialTheme.typography.bodyLarge,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
                Symbol(Symbols.OpenInNew, contentDescription = null, size = 16.dp, tint = scheme.onSurfaceVariant)
            }
        } else {
            Text(
                text = workspaceSubtitle(entry),
                style = MaterialTheme.typography.bodyLarge,
                color = scheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 4.dp)
            )
        }
    }
}
