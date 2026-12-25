package com.orch.app.ui.workspaces

import androidx.compose.ui.res.stringResource
import com.orch.app.R
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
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
import com.orch.app.ui.SyncState
import com.orch.app.ui.components.OrchButton
import com.orch.app.ui.components.OrchButtonStyle
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchScaffold
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.components.OrchTopBar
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
import uniffi.orch_protocol.ThreadSummaryDto

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun WorkspaceScreen(
    entry: WorkspaceEntry,
    sessions: List<ThreadSummaryDto>,
    sessionSync: SyncState,
    onRetry: () -> Unit,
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
    val scheme = MaterialTheme.colorScheme
    val uriHandler = LocalUriHandler.current
    val nowMillis = rememberNowMillis()
    val listState = rememberLazyListState()
    val groups = remember(sessions) { groupRuns(sessions) }
    var menuOpen by remember { mutableStateOf(false) }
    var confirmDelete by rememberSaveable { mutableStateOf(false) }
    var pendingRunDelete by rememberSaveable { mutableStateOf<String?>(null) }
    val openRepo: (() -> Unit)? = entry.repoUrl?.let { url ->
        { openExternalUri(uriHandler, url, area = "workspace", action = "open_repo") }
    }
    val hasMenu = openRepo != null || !entry.isDefault

    OrchScaffold(
        snackbarHostState = snackbarHostState,
        scrolled = { listState.canScrollBackward },
        topBar = {
            OrchTopBar(
                leading = {
                    OrchIconButton(glyph = Symbols.ArrowBack, contentDescription = stringResource(R.string.back), onClick = onBack, autoMirror = true)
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
                placeholder = "Start a conversation in ${entry.label}",
                onLaunch = onLaunch,
            )
        }
    ) {
        LazyColumn(
            state = listState,
            contentPadding = PaddingValues(bottom = OrchDimens.ListBottom),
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
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = OrchDimens.PageGutter)
                ) {
                    OrchButton(
                        text = stringResource(R.string.files),
                        onClick = onOpenFiles,
                        style = OrchButtonStyle.Tonal,
                        glyph = Symbols.FolderOpen,
                    )
                    OrchButton(
                        text = stringResource(R.string.terminal),
                        onClick = onOpenTerminal,
                        style = OrchButtonStyle.Tonal,
                        glyph = Symbols.Terminal,
                    )
                    OrchButton(
                        text = stringResource(R.string.new_run),
                        onClick = { onLaunch(LaunchAction.Type) },
                        glyph = Symbols.Add,
                    )
                }
            }
            if (sessionSync == SyncState.Failed) {
                item(key = "load-error") {
                    OrchNotice("Couldn't load threads", actionLabel = stringResource(R.string.retry), onAction = onRetry)
                }
            }
            if (sessions.isEmpty() && sessionSync == SyncState.Loading) {
                item(key = "loading") { OrchLoader() }
            } else if (sessions.isEmpty() && sessionSync == SyncState.Ready) {
                item(key = "empty") {
                    Text(
                        text = "No threads here yet. Start one below and it shows up here.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = scheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = OrchDimens.RowGutter, vertical = 24.dp)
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
            .padding(start = OrchDimens.RowGutter, end = OrchDimens.RowGutter, top = 2.dp, bottom = 18.dp)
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
