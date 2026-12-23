package com.orch.app.ui.runs

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import com.orch.app.protocol.OrchConstants
import com.orch.app.protocol.model.ThreadSummary
import com.orch.app.protocol.model.WorkspaceRef
import com.orch.app.ui.components.OrchEmptyState
import com.orch.app.ui.components.OrchIconButton
import com.orch.app.ui.components.OrchSearchField
import com.orch.app.ui.components.OrchSectionLabel
import com.orch.app.ui.components.orchTopBarFade
import com.orch.app.ui.home.rememberNowMillis
import com.orch.app.ui.icons.Symbols
import com.orch.app.ui.theme.OrchDimens
import com.orch.app.ui.theme.OrchTheme
import com.orch.app.ui.workspaces.WorkspaceRow
import com.orch.app.ui.workspaces.workspaceActivity
import com.orch.app.ui.workspaces.workspaceEntries

@Composable
fun SearchScreen(
    workspaces: List<WorkspaceRef>,
    sessions: List<ThreadSummary>,
    onBack: () -> Unit,
    onOpenRun: (String) -> Unit,
    onOpenWorkspace: (String) -> Unit
) {
    val colors = OrchTheme.colors
    val focusManager = LocalFocusManager.current
    val focusRequester = remember { FocusRequester() }
    val searchState = rememberTextFieldState()
    val query = searchState.text.toString().trim()
    val nowMillis = rememberNowMillis()
    val entries = remember(workspaces) { workspaceEntries(workspaces) }
    val activity = remember(sessions, entries) { workspaceActivity(sessions, entries) }
    val runMatches = remember(sessions, query) {
        if (query.isEmpty()) emptyList() else sessions.filter { session ->
            session.displayTitle().contains(query, ignoreCase = true) ||
                session.workspaceLabel.ifBlank { OrchConstants.DEFAULT_WORKSPACE_LABEL }.contains(query, ignoreCase = true)
        }
    }
    val workspaceMatches = remember(entries, query) {
        if (query.isEmpty()) emptyList() else entries.filter { entry ->
            entry.label.contains(query, ignoreCase = true) || entry.repoUrl?.contains(query, ignoreCase = true) == true
        }
    }

    LaunchedEffect(Unit) {
        focusRequester.requestFocus()
    }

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
            if (query.isEmpty()) {
                OrchEmptyState(
                    title = "Search runs and workspaces",
                    body = "Matches run titles, workspace names and repositories.",
                    glyph = Symbols.Search,
                    modifier = Modifier.padding(top = topBarInset)
                )
            } else {
                LazyColumn(
                    contentPadding = PaddingValues(top = topBarInset, bottom = 12.dp),
                    modifier = Modifier
                        .widthIn(max = OrchDimens.ContentMaxWidth)
                        .fillMaxSize()
                ) {
                    item(key = "runs-label") {
                        OrchSectionLabel(text = "Runs · ${runMatches.size}")
                    }
                    if (runMatches.isEmpty()) {
                        item(key = "runs-empty") { NoMatches(text = "No runs match \"$query\"") }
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
                    if (workspaceMatches.isEmpty()) {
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
                Text(
                    text = "Search",
                    style = MaterialTheme.typography.titleLarge,
                    color = colors.text,
                    modifier = Modifier.padding(start = 4.dp)
                )
            }
        }
        OrchSearchField(
            state = searchState,
            placeholder = "Search runs and workspaces",
            height = 56.dp,
            focusRequester = focusRequester,
            onSubmit = { focusManager.clearFocus() },
            modifier = Modifier
                .widthIn(max = OrchDimens.ContentMaxWidth + 20.dp)
                .padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 4.dp)
        )
    }
}

@Composable
private fun NoMatches(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodyMedium,
        color = OrchTheme.colors.textTertiary,
        modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp)
    )
}
