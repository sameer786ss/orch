package com.orch.app.ui.runs

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.ui.components.OrchActionChip
import com.orch.app.ui.components.OrchCenteredLoader
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchScaffold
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
import uniffi.orch_protocol.ThreadSummaryDto
import uniffi.orch_protocol.WorkspaceRefDto

@Composable
fun RunsScreen(
    workspaces: List<WorkspaceRefDto>,
    workspacesLoaded: Boolean,
    loading: Boolean,
    sessions: List<ThreadSummaryDto>,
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
    val listState = rememberLazyListState()

    LaunchedEffect(workspacesLoaded, filterEntry, filterUri) {
        if (workspacesLoaded && filterUri != null && filterEntry == null) filterUri = null
    }

    val visible = remember(sessions, entries, filterEntry) {
        if (filterEntry == null) sessions else sessionsInWorkspace(sessions, entries, filterEntry.key)
    }
    val groups = remember(visible) { groupRuns(visible) }

    OrchScaffold(
        snackbarHostState = snackbarHostState,
        scrolled = { visible.isNotEmpty() && listState.canScrollBackward },
        topBar = {
            HomeTopBar(
                user = user,
                onAccount = onAccount,
                leading = {
                    OrchActionChip(
                        label = filterEntry?.label ?: "All workspaces",
                        onClick = { showFilter = true },
                        leading = { WorkspaceGlyph(entry = filterEntry, size = 18.dp) },
                        trailingGlyph = Symbols.ExpandMore
                    )
                },
                actions = {
                    OrchIconButton(glyph = Symbols.Search, contentDescription = stringResource(R.string.search_runs), onClick = onSearch)
                }
            )
        },
        bottomBar = {
            LauncherPill(
                placeholder = "Start a conversation in $launchWorkspaceLabel",
                onLaunch = onLaunch,
            )
        }
    ) {
        when {
            visible.isEmpty() && loading -> OrchCenteredLoader()
            visible.isEmpty() && loadFailed -> OrchEmptyState(
                title = "Couldn't load your threads",
                body = "Check your connection and try again.",
                glyph = Symbols.Warning,
                isError = true,
                actionLabel = stringResource(R.string.try_again),
                onAction = onRetry,
            )
            visible.isEmpty() -> OrchEmptyState(
                title = if (filterEntry != null) "No threads in ${filterEntry.label}" else "No threads yet",
                body = "Describe a task below. Orch works on it in a cloud sandbox and pings you when it needs a decision.",
                glyph = Symbols.Stacks,
            )
            else -> LazyColumn(
                state = listState,
                contentPadding = PaddingValues(bottom = OrchDimens.ListBottom),
                modifier = Modifier
                    .widthIn(max = OrchDimens.ContentMaxWidth)
                    .fillMaxSize()
            ) {
                if (loadFailed) {
                    item(key = "refresh-failed") {
                        OrchNotice(
                            text = "Couldn't refresh everything",
                            actionLabel = stringResource(R.string.retry),
                            onAction = onRetry,
                            modifier = Modifier.padding(horizontal = OrchDimens.RowGutter, vertical = 4.dp)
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
    }

    if (showFilter) {
        WorkspacePickerSheet(
            workspaces = workspaces,
            sessions = sessions,
            selectedUri = filterEntry?.uri,
            includeAll = true,
            title = "Workspaces",
            subtitle = "Filter threads and choose where new conversations start",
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
