package com.orch.app.ui.workspaces

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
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
import com.orch.app.ui.components.OrchLoader
import com.orch.app.ui.components.OrchMenuItem
import com.orch.app.ui.components.OrchSnackbarHost
import com.orch.app.ui.components.OrchTile
import com.orch.app.ui.components.SegmentPosition
import com.orch.app.ui.components.openExternalUri
import com.orch.app.ui.components.orchTopBarFade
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

    val topBarInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + OrchDimens.BarHeight

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .fillMaxSize()
            .windowInsetsPadding(WindowInsets.ime.union(WindowInsets.navigationBars))
    ) {
        Box(
            contentAlignment = Alignment.TopCenter,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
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
                        horizontalArrangement = Arrangement.spacedBy(3.dp),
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
                            tonalColor = colors.container,
                            modifier = Modifier.weight(1f)
                        )
                        OrchButton(
                            text = "Terminal",
                            onClick = onOpenTerminal,
                            style = OrchButtonStyle.Tonal,
                            glyph = Symbols.Terminal,
                            position = SegmentPosition.Middle,
                            tonalColor = colors.container,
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
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .orchTopBarFade(colors.background)
                    .statusBarsPadding()
                    .height(OrchDimens.BarHeight)
                    .padding(horizontal = 14.dp)
            ) {
                OrchIconButton(glyph = Symbols.ArrowBack, contentDescription = "Back", onClick = onBack, autoMirror = true)
                Spacer(Modifier.weight(1f))
                if (deleting) {
                    OrchLoader(size = 20.dp, color = colors.error)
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
                                OrchMenuItem(
                                    glyph = Symbols.OpenInNew,
                                    title = "Open repository",
                                    modifier = Modifier.widthIn(min = 220.dp),
                                    onClick = {
                                        menuOpen = false
                                        openRepo()
                                    }
                                )
                            }
                            if (!entry.isDefault) {
                                OrchMenuItem(
                                    glyph = Symbols.Delete,
                                    title = "Delete workspace",
                                    destructive = true,
                                    modifier = Modifier.widthIn(min = 220.dp),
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
            if (snackbarHostState != null) {
                OrchSnackbarHost(hostState = snackbarHostState, modifier = Modifier.align(Alignment.BottomCenter))
            }
        }
        LauncherPill(
            placeholder = "Start a run in ${entry.label}",
            onLaunch = onLaunch,
            modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)
        )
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
    val colors = OrchTheme.colors
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 22.dp, end = 22.dp, top = 2.dp, bottom = 18.dp)
    ) {
        OrchTile(size = 56.dp, shape = RoundedCornerShape(18.dp)) {
            WorkspaceGlyph(entry = entry, size = 26.dp)
        }
        Text(
            text = entry.label,
            style = MaterialTheme.typography.headlineMedium,
            color = colors.text,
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
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(onClickLabel = "Open repository", role = Role.Button, onClick = onOpenRepo)
                    .padding(vertical = 2.dp)
            ) {
                Text(
                    text = repoUrl.removePrefix("https://").removePrefix("http://").removeSuffix(".git"),
                    style = MaterialTheme.typography.bodyMedium.copy(fontSize = MaterialTheme.typography.labelLarge.fontSize),
                    color = colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false)
                )
                Symbol(Symbols.OpenInNew, contentDescription = null, size = 16.dp, tint = colors.textSecondary)
            }
        } else {
            Text(
                text = workspaceSubtitle(entry),
                style = MaterialTheme.typography.bodyMedium.copy(fontSize = MaterialTheme.typography.labelLarge.fontSize),
                color = colors.textSecondary,
                modifier = Modifier.padding(top = 4.dp)
            )
        }
    }
}
