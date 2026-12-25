package com.orch.app.ui.runs

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.orch.app.R
import com.orch.app.data.clientConstants
import com.orch.app.ui.components.OrchCenteredLoader
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchNotice
import com.orch.app.ui.components.OrchScaffold
import com.orch.app.ui.components.OrchSearchField
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.OrchTopBar
import com.orch.app.ui.components.RequestInitialFocus
import com.orch.app.ui.home.rememberNowMillis
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.workspaces.WorkspaceRow
import com.orch.app.ui.workspaces.workspaceActivity
import com.orch.app.ui.workspaces.workspaceEntries
import uniffi.orch_protocol.ThreadSummaryDto
import uniffi.orch_protocol.WorkspaceRefDto

@Composable
fun SearchScreen(
    workspaces: List<WorkspaceRefDto>,
    sessions: List<ThreadSummaryDto>,
    loading: Boolean,
    loadFailed: Boolean,
    onRetry: () -> Unit,
    snackbarHostState: SnackbarHostState?,
    onBack: () -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit
) {
    val focusManager = LocalFocusManager.current
    val focusRequester = remember { FocusRequester() }
    val listState = rememberLazyListState()
    val searchState = rememberTextFieldState()
    val query by remember(searchState) { derivedStateOf { searchState.text.toString().trim() } }
    val nowMillis = rememberNowMillis()
    val entries = remember(workspaces) { workspaceEntries(workspaces) }
    val activity = remember(sessions, entries) { workspaceActivity(sessions, entries) }
    val runMatches = remember(sessions, query) {
        if (query.isEmpty()) emptyList() else sessions.filter { session ->
            session.displayTitle().contains(query, ignoreCase = true) ||
                session.workspaceLabel.ifBlank { clientConstants.defaultWorkspaceLabel }.contains(query, ignoreCase = true)
        }
    }
    val workspaceMatches = remember(entries, query) {
        if (query.isEmpty()) emptyList() else entries.filter { entry ->
            entry.label.contains(query, ignoreCase = true) || entry.repoUrl?.contains(query, ignoreCase = true) == true
        }
    }

    RequestInitialFocus(focusRequester)

    OrchScaffold(
        snackbarHostState = snackbarHostState,
        scrolled = { query.isNotEmpty() && listState.canScrollBackward },
        topBar = {
            Column(modifier = Modifier.fillMaxWidth()) {
                OrchTopBar(
                    leading = {
                        OrchIconButton(glyph = Symbols.ArrowBack, contentDescription = stringResource(R.string.back), onClick = onBack, autoMirror = true)
                    },
                    title = {
                        Text(
                            text = stringResource(R.string.search),
                            style = MaterialTheme.typography.titleLarge,
                            color = MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(start = 4.dp)
                        )
                    }
                )
                Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxWidth()) {
                    OrchSearchField(
                        state = searchState,
                        placeholder = "Search threads and workspaces",
                        focusRequester = focusRequester,
                        onSubmit = { focusManager.clearFocus() },
                        modifier = Modifier
                            .widthIn(max = OrchDimens.DockMaxWidth)
                            .padding(start = OrchDimens.DockGutter, end = OrchDimens.DockGutter, bottom = 8.dp)
                    )
                }
            }
        }
    ) {
        if (loading) {
            OrchCenteredLoader()
        } else if (query.isEmpty()) {
            OrchEmptyState(
                title = "Search threads and workspaces",
                body = "Matches thread titles, workspace names and repositories.",
                glyph = Symbols.Search,
                verticalArrangement = Arrangement.Top,
                modifier = Modifier.padding(top = 56.dp),
            )
        } else {
            LazyColumn(
                state = listState,
                contentPadding = PaddingValues(bottom = OrchDimens.ListBottom),
                modifier = Modifier
                    .widthIn(max = OrchDimens.ContentMaxWidth)
                    .fillMaxSize()
            ) {
                if (loadFailed) {
                    item(key = "sync-error") {
                        OrchNotice("Couldn't refresh results", actionLabel = stringResource(R.string.retry), onAction = onRetry)
                    }
                }
                item(key = "runs-label") {
                    OrchSectionLabel(text = "Threads · ${runMatches.size}")
                }
                if (!loadFailed && runMatches.isEmpty()) {
                    item(key = "runs-empty") { NoMatches(text = "No threads match \"$query\"") }
                }
                items(runMatches, key = { "run:${it.id}" }) { session ->
                    RunRow(
                        session = session,
                        nowMillis = nowMillis,
                        showWorkspace = true,
                        query = query,
                        onClick = {
                            focusManager.clearFocus()
                            onOpenRun(session.id)
                        }
                    )
                }
                item(key = "workspaces-label") {
                    OrchSectionLabel(text = "Workspaces")
                }
                if (!loadFailed && workspaceMatches.isEmpty()) {
                    item(key = "workspaces-empty") { NoMatches(text = "No workspaces match \"$query\"") }
                }
                items(workspaceMatches, key = { "ws:${it.key}" }) { entry ->
                    WorkspaceRow(
                        entry = entry,
                        activity = activity[entry.key],
                        deleting = false,
                        query = query,
                        onClick = {
                            focusManager.clearFocus()
                            onOpenWorkspace(entry.uri)
                        }
                    )
                }
            }
        }
    }
}

@Composable
private fun NoMatches(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = OrchDimens.RowGutter, vertical = 8.dp)
    )
}
