package com.orch.app.ui.runs

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.ui.components.OrchChip
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchSnackbarHost
import com.orch.app.ui.home.HomeTopBar
import com.orch.app.ui.home.LaunchAction
import com.orch.app.ui.home.LauncherPill
import com.orch.app.ui.home.UserIdentity
import com.orch.app.ui.home.rememberNowMillis
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.sheets.WorkspacePickerSheet
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.workspaces.WorkspaceGlyph
import com.orch.app.ui.workspaces.findEntry
import com.orch.app.ui.workspaces.sessionsInWorkspace
import com.orch.app.ui.workspaces.workspaceEntries

@Composable
fun RunsScreen(
    workspaces: List<WorkspaceRef>,
    workspacesLoaded: Boolean,
    sessions: List<ThreadSummary>,
    loadFailed: Boolean,
    launchWorkspaceLabel: String,
    user: UserIdentity,
    snackbarHostState: SnackbarHostState?,
    onRetry: () -> Unit,
    onOpenRun: (String) -> Unit,
    onDeleteRun: (String) -> Unit,
    onSelectWorkspace: (String) -> Unit,
    onNewWorkspace: () -> Unit,
    onSearch: () -> Unit,
    onAccount: () -> Unit,
    onLaunch: (LaunchAction) -> Unit
) {
    val entries = remember(workspaces) { workspaceEntries(workspaces) }
    var filterUri by rememberSaveable { mutableStateOf<String?>(null) }
    var showFilter by rememberSaveable { mutableStateOf(false) }
    var pendingDelete by rememberSaveable { mutableStateOf<String?>(null) }
    val filterEntry = remember(entries, filterUri) { entries.findEntry(filterUri) }
    val nowMillis = rememberNowMillis()

    LaunchedEffect(workspacesLoaded, filterEntry, filterUri) {
        if (workspacesLoaded && filterUri != null && filterEntry == null) filterUri = null
    }

    val visible = remember(sessions, entries, filterEntry) {
        if (filterEntry == null) sessions else sessionsInWorkspace(sessions, entries, filterEntry.key)
    }
    val groups = remember(visible) { groupRuns(visible) }

    val topBarInset = WindowInsets.statusBars.asPaddingValues().calculateTopPadding() + OrchDimens.BarHeight

    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier.fillMaxSize()
    ) {
        Box(
            contentAlignment = Alignment.TopCenter,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
        ) {
            when {
                visible.isEmpty() && loadFailed -> OrchEmptyState(
                    title = "Couldn't load your runs",
                    body = "Check your connection and try again.",
                    glyph = Symbols.Warning,
                    isError = true,
                    actionLabel = "Try again",
                    onAction = onRetry,
                    modifier = Modifier.padding(top = topBarInset)
                )
                visible.isEmpty() -> OrchEmptyState(
                    title = if (filterEntry != null) "No runs in ${filterEntry.label}" else "No runs yet",
                    body = "Describe a task below. Orch works on it in a cloud sandbox and pings you when it needs a decision.",
                    glyph = Symbols.Stacks,
                    modifier = Modifier.padding(top = topBarInset)
                )
                else -> LazyColumn(
                    contentPadding = PaddingValues(top = topBarInset, bottom = 12.dp),
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth)
                        .fillMaxSize()
                ) {
                    if (loadFailed) {
                        item(key = "refresh-failed") {
                            OrchNotice(
                                text = "Couldn't refresh everything",
                                actionLabel = "Retry",
                                onAction = onRetry,
                                modifier = Modifier.padding(horizontal = 22.dp, vertical = 4.dp)
                            )
                        }
                    }
                    runSections(
                        groups = groups,
                        nowMillis = nowMillis,
                        showWorkspace = filterEntry == null,
                        onOpen = onOpenRun,
                        onRequestDelete = { pendingDelete = it.id }
                    )
                }
            }
            HomeTopBar(
                user = user,
                onAccount = onAccount,
                leading = {
                    OrchChip(
                        label = filterEntry?.label ?: "All workspaces",
                        onClick = { showFilter = true },
                        leading = { WorkspaceGlyph(entry = filterEntry, size = 18.dp) },
                        trailingGlyph = Symbols.ExpandMore
                    )
                },
                actions = {
                    OrchIconButton(glyph = Symbols.Search, contentDescription = "Search runs", onClick = onSearch)
                },
                modifier = Modifier.align(Alignment.TopCenter)
            )
            if (snackbarHostState != null) {
                OrchSnackbarHost(hostState = snackbarHostState, modifier = Modifier.align(Alignment.BottomCenter))
            }
        }
        LauncherPill(
            placeholder = "Start a run in $launchWorkspaceLabel",
            onLaunch = onLaunch,
            modifier = Modifier.widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)
        )
    }

    if (showFilter) {
        WorkspacePickerSheet(
            workspaces = workspaces,
            sessions = sessions,
            selectedUri = filterEntry?.uri,
            includeAll = true,
            title = "Workspaces",
            subtitle = "Filter runs and choose where new runs start",
            onSelect = { uri ->
                showFilter = false
                filterUri = uri
                if (uri != null) onSelectWorkspace(uri)
            },
            onNewWorkspace = {
                showFilter = false
                onNewWorkspace()
            },
            onDismiss = { showFilter = false }
        )
    }

    pendingDelete?.let { id ->
        DeleteRunConfirmSheet(
            onConfirm = {
                pendingDelete = null
                onDeleteRun(id)
            },
            onDismiss = { pendingDelete = null }
        )
    }
}
